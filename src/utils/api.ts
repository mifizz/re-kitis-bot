import config from "config"

import { logger } from "./logger";
import { handleWSUpdate } from "../mail";
import type { BotDatabase } from "./database";
import type { Bot } from "grammy";

export type ApiVersion = "v1" | "v2"

export class APIFetchError extends Error {
  /** Код ошибки API, например `parser.source.outdated`. */
  public readonly code: string
  /** HTTP-статус ответа (0, если запрос не дошёл до API). */
  public readonly status: number

  constructor(code: string, status: number = 0) {
    super(code)
    this.name = "APIFetchError"
    this.code = code
    this.status = status
  }
}

export type APIResponseError = {
  message: string;
  code: string;
}
export type APIResponseSourcesByTypeExtended = {
  [key: string]: {
    id: number;
    category: string;
    status: string;
  }
}
export type APIResponseSourcesExtended = {
  [key: string]: {
    [key: string]: {
      id: number;
      category: string;
      status: string;
    }
  }
}

export type ScheduleLesson = {
  number: number;
  bells: string;
  subgroup: number;
  name: string;
  group: string;
  lecturer: string;
  room: string;
}

export type ScheduleDay = {
  date: string;
  weekday: string;
  lessons: ScheduleLesson[]
}

export type ScheduleWeek = {
  period_start: string;
  period_end: string;
  number: number;
  days: ScheduleDay[]
}

/**
 * Расписание в нормализованном виде: `weeks` есть всегда, независимо от
 * версии API. Для v1 плоский `days` нарезается на недели так же, как это
 * делает API для v2.
 */
export type Schedule = {
  modified_time: number;
  source_type: string;
  source: string;
  weeks: ScheduleWeek[];
}

type APIResponseScheduleV1 = {
  modified_time: number;
  source_type: string;
  source: string;
  days: ScheduleDay[];
}

type APIResponseScheduleV2 = {
  modified_time: number;
  source_type: string;
  source: string;
  weeks: ScheduleWeek[];
}

type APIResponseSchedule = APIResponseScheduleV1 | APIResponseScheduleV2

const SCHEDULE_WEEK_DAYS = 7

// base_uri указывается без версии, но старые конфиги могут содержать `/v1`.
const RAW_BASE_URI = config.get<string>("api.base_uri").replace(/\/+$/, "")
const BASE_URI_VERSION = RAW_BASE_URI.match(/\/v([12])$/)?.[1]
const API_BASE_URI = BASE_URI_VERSION
  ? RAW_BASE_URI.slice(0, -3)
  : RAW_BASE_URI

function readApiVersion(): ApiVersion {
  if (config.has("api.version")) {
    const raw = String(config.get("api.version")).trim().toLowerCase()
    if (raw !== "v1" && raw !== "v2")
      throw new Error(`Invalid api.version "${raw}": expected "v1" or "v2"`)
    return raw
  }
  // совместимость со старым конфигом, где версия была частью base_uri
  if (BASE_URI_VERSION) return `v${BASE_URI_VERSION}` as ApiVersion
  return "v2"
}

const API_VERSION: ApiVersion = readApiVersion()
const API_URI = `${API_BASE_URI}/${API_VERSION}`
const API_FORCE_SCHEDULE = config.get<boolean>("api.force")
// updates в v1 и v2 одинаковые, но адрес по умолчанию берём версионный
const API_UPDATES_URI = config.has("api.updates_uri")
  ? config.get<string>("api.updates_uri")
  : `${API_BASE_URI.replace(/^http/, "ws")}/${API_VERSION}/updates`

logger.debug("API configured", { version: API_VERSION, uri: API_URI })

async function fetchData<T>(uri: string): Promise<T> {
  let response: Response
  try {
    response = await fetch(API_URI + uri)
  } catch (err) {
    throw new APIFetchError("network.error", 0)
  }

  const text = await response.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch (err) {
    throw new APIFetchError(`http.invalid_json`, response.status)
  }

  if (!response.ok) {
    const error = body as Partial<APIResponseError>
    throw new APIFetchError(error.code ?? `http.status.${response.status}`, response.status)
  }
  return body as T
}

export async function getSourcesAll() {
  return await fetchData<APIResponseSourcesExtended>(`/sources?extended`)
}
export async function getSources(source_type: string) {
  return await fetchData<APIResponseSourcesByTypeExtended>(`/sources/${source_type}?extended`)
}
async function getSourceByID(source_id: number) {
  const sources_all = await getSourcesAll();
  for (const [type, sources] of Object.entries(sources_all)) {
    for (const [name, data] of Object.entries(sources)) {
      if (data.id !== source_id) continue;
      return { type, name, id: data.id, category: data.category, status: data.status };
    }
  }
  logger.warn(`Source with id ${source_id} not found`);
  return undefined;
}

/** Нарезает плоский список дней на недели по 7 дней (как это делает API в v2). */
export function splitScheduleDays(days: ScheduleDay[]): ScheduleWeek[] {
  const weeks: ScheduleWeek[] = []
  for (let start = 0; start < days.length; start += SCHEDULE_WEEK_DAYS) {
    const week_days = days.slice(start, start + SCHEDULE_WEEK_DAYS)
    const first = week_days[0]
    const last = week_days[week_days.length - 1]
    if (!first || !last) continue
    weeks.push({
      period_start: first.date,
      period_end: last.date,
      number: weeks.length + 1,
      days: week_days
    })
  }
  return weeks
}

function normalizeSchedule(response: APIResponseSchedule): Schedule {
  if ("weeks" in response) {
    return response
  }
  return {
    modified_time: response.modified_time,
    source_type: response.source_type,
    source: response.source,
    weeks: splitScheduleDays(response.days)
  }
}

export async function getSchedule(source_id: number) {
  // use database if 'api.force' is false
  if (!API_FORCE_SCHEDULE)
    return normalizeSchedule(await fetchData<APIResponseSchedule>(`/schedule/db/${source_id}`))

  // get schedule directly from site
  const source = await getSourceByID(source_id);
  if (!source) throw new APIFetchError("database.source.not_found", 404);

  // неактивный источник на сайте не отдаст живое расписание (410), сразу берём кэш
  if (source.status !== "active") {
    logger.debug("Source is inactive, using cached schedule", { source: source.name })
    return normalizeSchedule(await fetchData<APIResponseSchedule>(`/schedule/db/${source_id}`))
  }

  try {
    return normalizeSchedule(await fetchData<APIResponseSchedule>(`/schedule/${source.type}/${encodeURIComponent(source.name)}?force`))
  } catch (err) {
    // fallback to database
    logger.warn("Failed to fetch schedule from site, falling back to cache", { source: source.name, error: (err as Error).message })
    return normalizeSchedule(await fetchData<APIResponseSchedule>(`/schedule/db/${source_id}`))
  }
}

const WS_PING_INTERVAL_MS = 10_000
const WS_RECONNECT_DELAY_MS = 5_000

async function runWebsocketOnce(bot: Bot, db: BotDatabase) {
  const ws = new WebSocket(API_UPDATES_URI)
  let ping_timer: ReturnType<typeof setInterval> | undefined

  await new Promise<void>((resolve) => {
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      if (ping_timer) clearInterval(ping_timer)
      try { ws.close() } catch { /* ignore */ }
      resolve()
    }

    ws.addEventListener("open", () => {
      logger.info("Updates websocket connected")
    })
    ws.addEventListener("close", () => {
      logger.info("Updates websocket disconnected")
      finish()
    })
    ws.addEventListener("error", (e: Event) => {
      logger.error("Websocket error", { error: String(e) })
      finish()
    })
    ws.addEventListener("message", (e: MessageEvent) => {
      let data: Record<string, unknown>
      try {
        data = JSON.parse(String(e.data)) as Record<string, unknown>
      } catch (err) {
        logger.error("Failed to parse websocket message", { error: String(err) })
        return
      }
      handleWSUpdate(bot, db, data).catch((err: unknown) => {
        logger.error("Failed to handle websocket update", { error: String(err) })
      })
    })

    // keepalive: сервер закрывает соединение без сообщений ~30 секунд
    ping_timer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send("")
        return
      }
      logger.warn("Websocket is not ready, restarting...")
      finish()
    }, WS_PING_INTERVAL_MS)
  })
}

export async function initWebsocket(bot: Bot, db: BotDatabase) {
  while (true) {
    try {
      await runWebsocketOnce(bot, db)
    } catch (err) {
      logger.error("Websocket connection failed", { error: String(err) })
    }
    await new Promise((resolve) => setTimeout(resolve, WS_RECONNECT_DELAY_MS))
  }
}
