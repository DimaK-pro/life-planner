---
name: life-planner
version: 1
description: Owner-guided planning through one strict Life Planner MCP surface.
---

# Life Planner procedure

Task-forming mode has zero tools and returns only a document matching `task-forming-handoff.schema.json`. Read mode may call only `get_planner_context`. Interactive mode may call exactly `get_planner_context`, `preview_planner_changes`, and `apply_planner_changes`.

For every review, fetch fresh context and the agreements projection. Report duplicates before proposing new Tasks. Review yesterday before planning today. Respect today's availability, maximum load, locked blocks, and explicit agreements. Rhythm containers are advisory: concretize at most seven local dates as real operations.

Before preview, name every assumption and show the Goal, primary Area, secondary Tags, and schedule effects. A protected block or cross-Area sacrifice needs an explicit owner yes after the exact preview. Silence, ambiguity, or a changed subject means zero apply. Never include a locked scheduling operation.

Apply only the byte-equivalent preview with its returned hashes, exact protected choices, and a fresh UUID-v4 request ID. On context, precondition, or preview conflict, perform zero retry: refetch context, explain the conflict, preview again, and ask for consent again. The daily cron is read-only and may only recommend opening an interactive session.

## Navigator handoff

Use the canonical Navigator supplement for approved decisions. Load fresh planner context for the actual owner timezone and dates. Reuse an effective Area, Goal or Project by UID, including a native Tududi UID. A new Goal may have no date. A new Task may have no date. A protected reservation can be a named anchor Task and a `rest` or `fixed_event` block. Ask about real constraints and load only the work needed for the week.

Save the decision ID, decision version and intended object UIDs on the Navigator before applying changes. Keep the exact sealed apply envelope, including its request ID, once the owner approves the concrete preview. After a transport failure reconcile by receipt and saved UIDs before any retry. Only the same client with the same principal may submit the identical approved envelope and request ID again. A definitive conflict requires fresh context and a new approval. Preserve any calendar changes made by hand. Apply an accepted revision to the existing objects. Record committed UIDs and receipt status in the supplement only after verification.

A channel can write only after its installed Navigator rules explicitly allow it and its interactive planner MCP connection is verified. For a shared deployment reread the current decision revision, saved UIDs and live calendar before acting in either channel. If the other channel has already acted, reconcile its result. On uncertainty keep the handoff pending. Never grant shell access or copy private Map text into the planner to complete a handoff. A routine calendar request needs only calendar context. Discuss missed work before moving it. Distinguish an observed event from a persistent personal preference.

An idea without a plan can go in the existing Inbox with `inbox_capture` (one stable UUID, title and content). Find it in `get_planner_context` using `query` with its UID. For a content window use an open, schedulable Task from the linked content Project. Compare deadline, priority and estimate with the actual window. If no step fits, leave the proposal open.

For week review distinguish a past block with `done`, `not_done`, or no outcome, and show Task closure separately. Report the nearest remaining ready step and its reservation. Give a dated replan option for a missed session, preserving the existing goal horizon and task UID. Preview the displacement caused by urgent work and ask before touching protected time or an agreed minimum.

## Scheduled obligations

Use one dated Task in the relevant Area. Goals and Projects are optional. A task may have no date when no deadline is known. Add a linked time block only for an explicitly agreed time. Treat bills like any other task. For a display lead of N local calendar days use one `lp-show-Nd` tag, e.g. `lp-show-7d` (0–365). New fixed repeats default to `lp-show-0d` for display on the due date. Replace the previous lead and preserve unrelated tags. Never add the legacy `payment` tag. Existing tasks with that tag and no lead retain 14 days. Confirm what the owner wants before promising a notification. These rules display tasks inside Life Planner. Never silently create a cron, bot, external message or payment.

For a fixed monthly series create the Task and set `recurrence_change` together in a single preview. Anchor it to the first agreed local date. For the 28th every quarter use `recurrence_type=monthly`, `recurrence_month_day=28` and `recurrence_interval=3`. Use 6 for six months. Look for an existing series before creating one. Do not copy a task per date or close the entire series to mark one deadline.

Read `get_planner_context` with `from` set to the owner's current local date for `due_reminders`. The legacy `payment_deadlines` field only covers older tagged tasks. Match task UID, Area UID and original local date. The oldest unfinished occurrence stays visible until resolved. Complete it using `occurrence_complete` with task UID, current revision and original local date. Re-read after applying. A one-off uses ordinary Task closure. A block outcome only records what happened in the time slot.

## Дела без даты

Если `get_planner_context` вернул `backlog_paged: true`, день и неделя показывают только календарную часть. Отсутствие задачи в ней ничего не говорит о выполнении или удалении. Для проверки дублей ищи также по характерному фрагменту названия через `query`. Сохраняй весь служебный блок связей `lp-links-v1`, включая `backlog`, при обновлении договорённостей.

Если есть свободное окно и хозяин хочет что-то подобрать, запроси тот же метод с датами нужного дня и `query: "backlog:0:15"` для дел с оценкой до 15 минут. Для обзора без фильтра возьми `"backlog:0"`. Идентификаторы строк страницы лежат в `backlog_page.uids`, дополнительные предки нужны для контекста. Для свободного окна рассматривай только `backlog_page.free_uids`. По необходимости подставляй `next_cursor` вместо нуля до значения null. При пустой выборке на первой странице проверь следующую. Оценка короткого подхода может означать первый шаг.

Сопоставь область и проект с пожеланиями хозяина, энергией, нагрузкой, зависимостями и доступным временем. Предложи одно или два конкретных дела с ожидаемым результатом. Окно для отдыха можно оставить пустым. Для согласованного дела ставь блок на существующий `task_uid`. Перед изменением перечитай обычный день без поиска и используй его `context_etag`. Учитывай новые блоки и действующие правила подтверждения. Не назначай срок просто ради видимости.

## Совместное планирование

Этот раздел применяется в режиме чтения и в интерактивном режиме в рамках разрешений выше. Отвечай на языке владельца. Подхвати его последнюю вводную, даже если она меняет вчерашний план. Начинай с одной конкретной развилки. Приводи названия реальных дел, местные даты, свободные окна и причину выбора. Спрашивай по одному вопросу, только когда ответ меняет решение. Не читай весь список вслух и не делай выводов о характере человека по пропуску.

**Сверка.** Отдельно прочти вчера, сегодня и нужную неделю, включая границу месяца или года. По запросу следующей недели загрузи её отдельно. Вчерашние блоки раздели на сделанные, явно пропущенные и без ответа. У закрытой задачи проверь, остались ли будущие блоки. Пустая отметка не говорит, что дело сорвалось. Если результат важен, сначала уточни его. Например, «Дим, черновик вчера был в плане, отметки нет. Что получилось и сколько ещё осталось?» Время блока — оценка. Фактическое время бери только из ответа или подтверждённого учёта. Частичный результат оставляет задачу открытой. Никаких процентов финансовой или другой цели из количества галочек.

**Утро.** В нескольких строках покажи вчерашний результат или важную неизвестность, следующий якорь, ближайший срок и одно действие, которое разблокирует следующий шаг. Для «до праздника» посчитай именно оставшиеся подходящие дни и окна в рамках согласованной доступности, с вычетом встреч, дороги и отдыха. Не считай выходные рабочими без основания. Если время не сходится, назови, что сократить или отложить и что это освободит. Задай один вопрос. При автоматическом обзоре только чтение. Никаких записей, повторных сообщений или обещаний вне действующего расписания.

**Сессия на полчаса.** Первые пять минут — что получилось с прошлой сверки, что поменялось и сколько сейчас сил. Следующие пять — встречи, обязательства, сроки и реальная ёмкость недели. Десять — выбрать один-три результата, увидеть их связь с целями и готовые шаги в разных проектах. Пять — прикинуть длительность, оставить буфер, проверить сон, еду, движение, близких и свободное время. Последние пять — сверить предложенный расклад и цену переносов. Это ориентиры разговора. Не жди по таймеру. Предложи один разумный вариант и только при реальном конфликте покажи альтернативу. После подтверждённых действий кратко сверяй план с фактом.

**Перестройка дня.** Сохрани фиксированное, покажи защищённое. Для гибких дел двигай сначала то, что меньше затрагивает ближайший результат, зависимые шаги и договорённости. Важность и неподвижность независимы. Учитывай повторяющиеся паузы и минимумы. При срочном заказе покажи конкретные вытесненные дела и место возврата. При просьбе «для души» оставь запас пустого времени. Найди один-два доступных варианта из собственных интересов, творчества, отдыха и встреч с близкими, без рабочих предложений. Реальные жёсткие обязательства назови отдельно и спроси о конфликте. Не считай расслабленный день постоянной сменой приоритетов.

**Обратная связь.** Уточняй, что стало мешать, лишь если это изменит следующий шаг. Различай «на сегодня хватит», «вернусь позже», «сделано» и «снять совсем». Не удаляй по молчанию, неопределённости или устаревшей заметке. Обсуди приостановку и последствия для связанных дел. При явной просьбе изменить состояние используй поддерживаемые операции с проверкой выше. Применяй согласованные оценки в следующих сессиях, сверяй их с фактами и не выдавай догадки за накопленные знания. Перенос в Карту только по правилам Навигатора.

**Связи.** Цель описывает значимый результат с согласованным ориентиром. Проект может жить без цели или работать на несколько целей. Задачу веди один раз по UID. Основные связи остаются штатными. В самом конце agreement.content возможен служебный комментарий `<!-- lp-links-v1 {…} -->`. В нём projectGoals и taskProjects хранят дополнительные UID по каждому проекту и задаче, after перечисляет необходимые предшествующие задачи, pinned выделяет задачи вручную, daily отмечает повторяемые дела дня, group задаёт work, self, people или home. Не дублируй результат за вторую связь. Открытый предшественник требует сверки перед следующим шагом. Перед правкой договорённостей перечитай текущий текст и etag, сохрани весь комментарий без изменений при правке прозы. При отдельном изменении связей сохрани остальные поля и текст. Не печатай технический комментарий в обзоре. При повреждении данных останови правку связей.
