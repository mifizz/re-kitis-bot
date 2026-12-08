import { APIFetchError, getSchedule, type ScheduleLesson } from "./api"
import { logger } from "./logger"

const SOURCE_TYPE_GEN = {
  group: "группы",
  lecturer: "преподавателя",
  room: "аудитории"
} as const
type SourceType = keyof typeof SOURCE_TYPE_GEN

const SEP = "--------------------------"
const MAX_LESSON_NAME = 80
const EMPTY_WEEKDAYS = ["Суббота", "Воскресенье"]

const LESSON_FORMATS: Record<SourceType, string> = {
  group: "<b>{number}</b> <i>{bells}</i> - {name} - <i>{room}</i>",
  lecturer: "<b>{number}</b> <i>{bells}</i> - {name} - {group} - <i>{room}</i>",
  room: "<b>{number}</b> <i>{bells}</i> - {name} - {group} - <i>{lecturer}</i>"
}

const ERROR_MESSAGES: Record<string, string> = {
  "network.error": "Не удалось связаться с API КИТиСа. Попробуйте позже.",
  "database.source.not_found": "Источник не найден. Возможно, он был переименован или удалён — выберите его заново в настройках.",
  "database.schedule.not_found": "Расписание для этого источника ещё не загружено. Попробуйте позже.",
  "database.sources.not_found": "Расписание для этого источника ещё не загружено. Попробуйте позже.",
  "database.timed_out": "API не успело ответить. Попробуйте позже.",
  "http.timed_out": "API не успело ответить. Попробуйте позже.",
  "parser.source.not_found": "Источник не найден на сайте колледжа. Возможно, он был переименован.",
  "parser.source.outdated": "Источник больше не активен на сайте колледжа.",
  "parser.not_implemented": "Не удалось разобрать расписание на сайте. Возможно, изменилась его разметка."
}

export type ScheduleMessage = {
  /** Готовый текст сообщения (HTML). */
  text: string
  /** Индекс показанной недели (0-based, уже ограничен доступным диапазоном). */
  week: number
  /** Всего недель в расписании; 0 — показать навигацию нельзя. */
  weeks: number
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

function formatLesson(source_type: SourceType, lesson: ScheduleLesson) {
  const number = lesson.number === -1 ? "-" : `${lesson.number})`
  let name = lesson.name
  if (name.length > MAX_LESSON_NAME) name = `${name.slice(0, MAX_LESSON_NAME - 3)}...`
  if (lesson.subgroup > 0) name = `${name} (${lesson.subgroup})`

  return LESSON_FORMATS[source_type].replace(/\{(\w+)\}/g, (_, key: string) => {
    switch (key) {
      case "number": return escapeHtml(number)
      case "bells": return escapeHtml(lesson.bells)
      case "name": return escapeHtml(name)
      case "group": return escapeHtml(lesson.group)
      case "lecturer": return escapeHtml(lesson.lecturer)
      case "room": return escapeHtml(lesson.room || "Дистант")
      default: return ""
    }
  })
}

function errorMessage(err: unknown): ScheduleMessage {
  let text: string
  if (err instanceof APIFetchError) {
    text = ERROR_MESSAGES[err.code] ?? `Неизвестная ошибка: ${err.code}`
    logger.warn("Failed to get schedule", { code: err.code, status: err.status })
  } else {
    text = `Неизвестная ошибка: ${err instanceof Error ? err.message : String(err)}`
    logger.error("Failed to get schedule", { error: String(err) })
  }
  return { text, week: 0, weeks: 0 }
}

export async function getScheduleMessage(source_id: number, week: number = 0): Promise<ScheduleMessage> {
  try {
    const schedule = await getSchedule(source_id)
    if (!schedule) {
      return { text: "Не удалось получить расписание! Попробуйте позже.", week: 0, weeks: 0 }
    }
    if (schedule.weeks.length === 0) {
      return { text: "Расписание для этого источника пока пустое. Попробуйте позже.", week: 0, weeks: 0 }
    }

    const week_index = Math.min(Math.max(week, 0), schedule.weeks.length - 1)
    const current = schedule.weeks[week_index]!
    const source_type: SourceType = schedule.source_type in SOURCE_TYPE_GEN
      ? schedule.source_type as SourceType
      : "group"

    let msg = `Расписание ${SOURCE_TYPE_GEN[source_type]} <b>${escapeHtml(schedule.source)}</b>\n${SEP}\n`
    msg += `\n<b>${current.period_start} - ${current.period_end}</b>`
    if (schedule.weeks.length > 1) msg += ` · неделя ${current.number} из ${schedule.weeks.length}`
    msg += "\n"

    // fill days if any of days has lessons
    if (current.days.find((d) => d.lessons.length > 0)) {
      for (const day of current.days) {
        if (day.lessons.length == 0 && EMPTY_WEEKDAYS.includes(day.weekday)) continue

        msg += `\n${day.date} - <b>${day.weekday}</b>\n\n`
        for (const lesson of day.lessons) {
          msg += formatLesson(source_type, lesson) + "\n"
        }
        msg += `\n${SEP}\n`
      }
    }
    // no lessons in this week
    else {
      msg += `\nНа этой неделе нет пар 👀\n\n${SEP}\n`
    }

    const modified_time_s = new Date(schedule.modified_time * 1000).toLocaleDateString("ru-RU", {
      timeZone: "Europe/Kaliningrad",
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    })
    msg += `Обновлено: ${modified_time_s}`

    return { text: msg, week: week_index, weeks: schedule.weeks.length }
  } catch (err) {
    return errorMessage(err)
  }
}
