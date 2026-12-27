import SwiftUI
import Charts

// The views that draw time and amounts: a chart, stat tiles, a calendar, a
// timeline and a habit grid. Where a mark goes is worked out in Plot.swift.

// MARK: Chart

struct ChartView: View {
    @Environment(\.cortex) private var theme
    let chart: ChartResult
    /// The options of the fields on the x axis and behind the series, when
    /// they are selects: a chart takes their colours when that tells its
    /// categories apart.
    let x: [SelectOption]
    let series: [SelectOption]
    let width: CGFloat
    @ScaledMetric(relativeTo: .caption) private var scale: CGFloat = 1
    @State private var showing = Set<String>()
    @State private var picked: String?

    private var height: CGFloat { ["small": 160, "large": 360][chart.height] ?? 260 }

    var body: some View {
        if ["donut", "pie"].contains(chart.chartType) { round } else { plot }
    }

    private func colors(_ names: [String], _ options: [SelectOption]) -> [Color] {
        let chosen = Plot.optionColors(names, options)
        return names.indices.map { index in chosen.flatMap { theme.mark($0[names[index]]) } ?? theme.series(index) }
    }

    @ViewBuilder private var plot: some View {
        let frame = Plot.frame(chart, showing: showing, today: Day.text(.now))
        let whole = Plot.frame(chart, today: Day.text(.now)).lines, all = whole.map(\.name)
        if frame.xs.isEmpty {
            Quiet(icon: "chart.bar", title: "No data points yet", hint: "Rows with a value for the chart’s fields show here.")
        } else {
            let tints = Dictionary(zip(all, colors(all, series)), uniquingKeysWith: { first, _ in first })
            let bars = chart.chartType == "bar"
            let room = max(60, width - 44)
            // One colour to a bar when the x axis is a select of its own colours.
            let perBar = bars && !frame.multi ? Plot.optionColors(frame.xs, x) : nil
            // As many labels as have room to be read; with room for two or fewer, the first and the last.
            let fit = Int(Double(room) / (64 * Double(scale)))
            let step = max(1, Int((Double(frame.xs.count) / Double(max(1, fit))).rounded(.up)))
            let labelled = Set(fit <= 2 && frame.xs.count > fit ? [frame.xs.first, frame.xs.last].compactMap { $0 }
                               : frame.xs.enumerated().filter { $0.offset % step == 0 }.map(\.element))
            // A bar, or a stack of them, carries its total when there is room to read one over each.
            let totals = bars && (frame.stacked || !frame.multi) && room / CGFloat(frame.xs.count) >= 26 * scale

            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline) {
                    Text(Plot.measure(chart.yLabel))
                    Spacer()
                    if let picked, let index = frame.xs.firstIndex(of: picked) {
                        let total = frame.lines.reduce(0) { $0 + $1.values[index] }
                        Text(Plot.label(picked) + (frame.multi && !frame.stacked ? "" : " · " + Figures.plain(total)))
                            .foregroundStyle(theme.ink).monospacedDigit()
                    }
                }
                .font(.caption).foregroundStyle(theme.muted)

                Chart {
                    ForEach(frame.lines) { line in
                        ForEach(Array(frame.xs.enumerated()), id: \.offset) { index, x in
                            let value = line.values[index]
                            let tint = perBar.flatMap { theme.mark($0[x]) } ?? tints[line.name] ?? theme.series(0)
                            if bars {
                                if frame.multi && !frame.stacked {
                                    BarMark(x: .value("x", x), y: .value("y", value))
                                        .position(by: .value("Series", line.name)).foregroundStyle(tint).cornerRadius(2)
                                } else {
                                    BarMark(x: .value("x", x), y: .value("y", value),
                                            width: .fixed(Plot.barWidth(Double(room), count: frame.xs.count)))
                                        .foregroundStyle(tint).cornerRadius(2)
                                        .annotation(position: .top, spacing: 2) {
                                            let total = frame.lines.reduce(0) { $0 + $1.values[index] }
                                            if totals && line.name == frame.lines.last?.name && total != 0 {
                                                Text(Plot.compact(total)).font(.caption2).foregroundStyle(theme.muted)
                                            }
                                        }
                                }
                            } else {
                                if chart.chartType == "area" {
                                    AreaMark(x: .value("x", x), y: .value("y", value), series: .value("Series", line.name),
                                             stacking: frame.stacked ? .standard : .unstacked)
                                        .foregroundStyle(tint.opacity(frame.stacked ? 0.7 : 0.22))
                                }
                                if chart.chartType != "area" || !frame.stacked {
                                    LineMark(x: .value("x", x), y: .value("y", value), series: .value("Series", line.name))
                                        .foregroundStyle(tint).lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                                    if frame.xs.count <= 31 {
                                        PointMark(x: .value("x", x), y: .value("y", value)).foregroundStyle(tint).symbolSize(frame.xs.count == 1 ? 60 : 22)
                                    }
                                }
                            }
                        }
                    }
                    if let picked { RuleMark(x: .value("x", picked)).foregroundStyle(theme.muted.opacity(0.5)).lineStyle(StrokeStyle(lineWidth: 1)) }
                }
                .chartYScale(domain: (frame.ticks.first ?? 0)...(frame.ticks.last ?? 1))
                .chartYAxis {
                    AxisMarks(position: .leading, values: frame.ticks) { value in
                        AxisGridLine().foregroundStyle(theme.border.opacity(0.6))
                        AxisValueLabel { if let number = value.as(Double.self) { Text(Plot.compact(number)).foregroundStyle(theme.muted) } }
                    }
                }
                .chartXAxis {
                    AxisMarks { value in
                        let x = value.as(String.self) ?? ""
                        if labelled.contains(x) {
                            AxisValueLabel(anchor: x == frame.xs.first ? .topLeading : x == frame.xs.last ? .topTrailing : .top) {
                                Text(Plot.label(x)).foregroundStyle(theme.muted)
                            }
                        }
                    }
                }
                .chartLegend(.hidden)
                // The system's own selection wants a finger held and dragged, and
                // lets go of the value with it. A tap picks a point and its value
                // stays up, until the same point is tapped again.
                .chartOverlay { proxy in
                    GeometryReader { geometry in
                        Rectangle().fill(.clear).contentShape(Rectangle())
                            .onTapGesture { place in
                                guard let plot = proxy.plotFrame else { return }
                                let at: String? = proxy.value(atX: place.x - geometry[plot].origin.x)
                                picked = at == picked ? nil : at
                            }
                    }
                }
                .frame(height: height)
                .accessibilityLabel("\(Plot.measure(chart.yLabel)) by \(Names.inline(chart.xLabel))")

                if frame.allZero { Text("Every value is 0 so far").font(.caption).foregroundStyle(theme.muted) }
                if frame.multi && chart.legend {
                    Flow(spacing: 4) {
                        ForEach(all, id: \.self) { name in
                            let on = showing.isEmpty || showing.contains(name)
                            let value = picked.flatMap { x in frame.xs.firstIndex(of: x) }.flatMap { index in frame.lines.first { $0.name == name }?.values[index] }
                            Button { showing = showing == [name] ? [] : [name] } label: {
                                HStack(spacing: 5) {
                                    Circle().fill(tints[name] ?? theme.series(0)).frame(width: 8, height: 8)
                                    // Its sum over the chart, or its value at the point picked.
                                    let figure = value.map { Figures.plain($0) } ?? Plot.compact(whole.first { $0.name == name }?.total ?? 0)
                                    Text("\(name) \(Text(figure).foregroundStyle(theme.muted))").font(.caption).monospacedDigit()
                                }
                                .padding(.horizontal, 8).frame(minHeight: 32).opacity(on ? 1 : 0.45).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint(showing == [name] ? "Shows every series" : "Shows only this series")
                        }
                    }
                }
            }
        }
    }

    /// A donut or a pie: the slices in the computer's order, and beside or
    /// under them what each stands for.
    @ViewBuilder private var round: some View {
        let slices = Plot.foldSlivers(chart.points.filter { $0.value > 0 })
        if slices.isEmpty {
            Quiet(icon: "chart.pie", title: "Nothing to draw yet", hint: "Every value is zero or empty.")
        } else {
            let total = slices.reduce(0) { $0 + $1.value }
            let tints = colors(slices.map(\.x), x)
            let side = min(height, width >= 420 ? width * 0.45 : width * 0.7)
            let ring = Chart {
                ForEach(Array(slices.enumerated()), id: \.offset) { index, slice in
                    SectorMark(angle: .value("y", slice.value), innerRadius: .ratio(chart.chartType == "donut" ? 0.62 : 0), angularInset: 1)
                        .foregroundStyle(tints[index]).cornerRadius(2)
                }
            }
            .chartBackground { _ in
                if chart.chartType == "donut" {
                    VStack(spacing: 0) {
                        Text(Plot.compact(total)).font(.title3.weight(.semibold)).monospacedDigit()
                        Text(Plot.measure(chart.yLabel)).font(.caption2).foregroundStyle(theme.muted)
                    }
                }
            }
            .frame(width: side, height: side)
            .accessibilityLabel("\(Plot.measure(chart.yLabel)) by \(Names.inline(chart.xLabel)), \(Figures.plain(total)) in all")
            let key = VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(slices.enumerated()), id: \.offset) { index, slice in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Circle().fill(tints[index]).frame(width: 8, height: 8)
                        Text(Plot.label(slice.x)).lineLimit(1)
                        Spacer(minLength: 6)
                        Text(Figures.plain(slice.value) + " · " + Figures.percent(slice.value / total * 100)).foregroundStyle(theme.muted).monospacedDigit()
                    }
                    .font(.footnote).accessibilityElement(children: .combine)
                }
            }
            if width >= 420 { HStack(spacing: 20) { ring; key } }
            else { VStack(spacing: 12) { ring; key } }
        }
    }
}

// MARK: Stats

/// Figures as tiles: the number over what it counts.
struct StatsView: View {
    @Environment(\.cortex) private var theme
    @Environment(\.dynamicTypeSize) private var type
    let stats: [Stat]
    /// The tiles as the view writes them: a unit, and which way is good.
    let entries: [Tiles.Entry]
    let units: [String: String]
    let width: CGFloat

    var body: some View {
        if stats.isEmpty {
            Quiet(icon: "number", title: "No tiles yet", hint: "Add one to this view on the desktop: a count, a sum, or a formula over other tiles.")
        } else {
            // Larger text needs the room: a figure is never cut to fit three to a row.
            let fit = Tiles.columns(width: Double(width), count: stats.count)
            let count = type.isAccessibilitySize ? 1 : type >= .xLarge ? min(fit, 2) : fit
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8, alignment: .top), count: count), spacing: 8) {
                ForEach(Array(stats.enumerated()), id: \.offset) { _, stat in tile(stat) }
            }
        }
    }

    private func tile(_ stat: Stat) -> some View {
        let entry = entries.first { Tiles.label($0) == stat.label }
        let sense = stat.value == nil ? nil : Tiles.sense(entry, label: stat.label)
        let share = ["percent", "progress", "ring"].contains(stat.format ?? "")
        let unit = share || stat.value == nil ? "" : units[stat.label] ?? ""
        let figure = Tiles.text(stat, unsigned: sense != nil)
        let delta = sense.flatMap { sense in stat.value.map { Tiles.delta($0, sense) } }
        return VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                if let delta, !delta.glyph.isEmpty {
                    Text(delta.glyph).font(.footnote).foregroundStyle(delta.tone == .good ? theme.tag : theme.late)
                        .accessibilityLabel(delta.glyph == "▲" ? "Up" : "Down")
                }
                Text(Tiles.unitLeads(unit) ? unit + figure : unit.isEmpty ? figure : figure + " " + unit)
                    .font(.title3.weight(.semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
                    .foregroundStyle(delta.map { $0.tone == .good ? theme.tag : $0.tone == .bad ? theme.late : theme.ink } ?? theme.ink)
                if stat.format == "ring", let value = stat.value {
                    Circle().stroke(theme.active, lineWidth: 3)
                        .overlay { Circle().trim(from: 0, to: min(1, max(0, value / 100))).stroke(theme.accent, style: StrokeStyle(lineWidth: 3, lineCap: .round)).rotationEffect(.degrees(-90)) }
                        .frame(width: 16, height: 16).accessibilityHidden(true)
                }
            }
            Text(Tiles.changeLabel(entry, label: stat.label, entries: entries)).font(.caption).foregroundStyle(theme.muted)
                .lineLimit(2).multilineTextAlignment(.leading)
            if let error = stat.error { Text(error).font(.caption2).foregroundStyle(theme.late).lineLimit(3) }
        }
        .padding(10).frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
        .background(theme.active.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
        .accessibilityElement(children: .combine)
    }
}

// MARK: Calendar

/// A month of days with a mark under each for what falls on it, and under
/// the month the rows of the day picked: a day's cell is too small to hold
/// their names.
struct CalendarView: View {
    @Environment(\.cortex) private var theme
    let table: ViewTable
    let spec: String
    let width: CGFloat
    let open: ((ViewRow) -> Void)?
    let add: (([String: String]) -> Void)?
    @ScaledMetric(relativeTo: .footnote) private var scale: CGFloat = 1
    @State private var day: String?
    @State private var mode: String?

    private static let modes = ["month", "week", "day"]

    var body: some View {
        let events = Almanac.events(table, spec: spec), today = Day.text(.now)
        let field = Almanac.dateField(table, spec: spec), end = Almanac.endField(table, spec: spec, date: field)
        // A calendar opens on its busiest month, at today when that is this one.
        let opening = Almanac.opening(events, today: today)
        let picked = day ?? (today.hasPrefix(opening) ? today : events.map(\.start).filter { $0.hasPrefix(opening) }.min() ?? opening + "-01")
        let mode = mode ?? Self.modes.first { $0 == Spec.plain(spec, "mode") } ?? "month"
        let month = String(picked.prefix(7))
        let weeks = mode == "month" ? Almanac.weeks(of: month) : mode == "week" ? [Day.monday(picked)] : []
        let onDay = events.filter { $0.start <= picked && $0.end >= picked }
        let cell = width / 7

        VStack(alignment: .leading, spacing: 8) {
            // What is showing reads from the leading edge; what moves it is together
            // at the trailing one, as in the system's own calendar.
            HStack(spacing: 0) {
                Text(title(picked, mode)).font(.subheadline.weight(.semibold)).foregroundStyle(theme.ink).lineLimit(1).minimumScaleFactor(0.8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if picked != today {
                    Button("Today") { day = today }.font(.footnote).frame(minHeight: 44).padding(.trailing, 6)
                }
                Button { move(picked, mode, by: -1, today: today) } label: { Image(systemName: "chevron.left").frame(width: 40, height: 44) }
                    .accessibilityLabel("Earlier")
                Button { move(picked, mode, by: 1, today: today) } label: { Image(systemName: "chevron.right").frame(width: 40, height: 44) }
                    .accessibilityLabel("Later")
            }
            .buttonStyle(.plain).foregroundStyle(theme.link)

            Picker("Shows", selection: Binding(get: { mode }, set: { self.mode = $0 })) {
                ForEach(Self.modes, id: \.self) { Text($0.capitalized).tag($0) }
            }
            .pickerStyle(.segmented)

            if !weeks.isEmpty {
                VStack(spacing: 2) {
                    HStack(spacing: 0) {
                        ForEach(0..<7, id: \.self) { index in
                            Text(Habits.weekday(Day.add(weeks[0], index), short: cell < 44 * scale)).font(.caption2).foregroundStyle(theme.muted)
                                .frame(width: cell)
                        }
                    }
                    .accessibilityHidden(true)
                    ForEach(weeks, id: \.self) { week in
                        self.week(week, events: events, picked: picked, today: today, month: mode == "month" ? month : nil, cell: cell)
                    }
                }
            }

            VStack(alignment: .leading, spacing: 0) {
                Text(Day.date(picked).map { Day.long($0) } ?? picked).font(.footnote.weight(.semibold)).foregroundStyle(theme.muted)
                    .accessibilityAddTraits(.isHeader)
                if onDay.isEmpty { Text("Nothing on this day").font(.subheadline).foregroundStyle(theme.muted).padding(.vertical, 10) }
                ForEach(onDay) { event in
                    Button {
                        if let row = table.rows.first(where: { $0.id == event.id }) { open?(row) }
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Circle().fill(theme.mark(event.color) ?? theme.accent).frame(width: 8, height: 8)
                            Text(event.title).font(.subheadline).multilineTextAlignment(.leading)
                            Spacer(minLength: 6)
                            if event.end != event.start { Text(Schedule.span(event.start, event.end)).font(.caption).foregroundStyle(theme.muted) }
                        }
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).disabled(open == nil)
                    .overlay(alignment: .bottom) { theme.border.opacity(0.6).frame(height: 1) }
                }
                if let add {
                    NewRow(label: Names.new(Spec.collection(Spec.source(spec))) + " on " + (Day.date(picked).map { Day.dayMonth($0) } ?? picked)) {
                        add([field: picked])
                    }
                }
            }
            Text("Dated by \(Names.display(field))" + (end.map { " → " + Names.display($0) } ?? "")).font(.caption).foregroundStyle(theme.muted)
        }
    }

    /// One week: the day numbers, and under them a bar for each row, as long as the days it runs.
    private func week(_ monday: String, events: [Almanac.Event], picked: String, today: String, month: String?, cell: CGFloat) -> some View {
        let placed = Almanac.place(events, week: monday), lanes = 3
        let numbers = 30 * scale
        return ZStack(alignment: .topLeading) {
            HStack(spacing: 0) {
                ForEach(0..<7, id: \.self) { index in
                    let date = Day.add(monday, index)
                    Text(String(Int(date.suffix(2)) ?? 0)).font(.footnote).monospacedDigit()
                        .fontWeight(date == today ? .bold : .regular)
                        .foregroundStyle(date == picked ? theme.onAccent : date == today ? theme.accent
                                         : month.map { date.hasPrefix($0) } ?? true ? theme.prose : theme.muted.opacity(0.55))
                        .frame(width: numbers, height: numbers)
                        .background { if date == picked { Circle().fill(theme.accent) } }
                        .frame(width: cell)
                }
            }
            ForEach(placed.filter { $0.lane < lanes }) { item in
                Capsule().fill(theme.mark(item.event.color) ?? theme.accent)
                    .frame(width: max(4, cell * CGFloat(item.span) - 6), height: 4)
                    .offset(x: cell * CGFloat(item.column) + 3, y: numbers + 2 + CGFloat(item.lane) * 6)
            }
            // A day is pressed anywhere in its column, number or bars.
            HStack(spacing: 0) {
                ForEach(0..<7, id: \.self) { index in
                    let date = Day.add(monday, index)
                    let count = events.filter { $0.start <= date && $0.end >= date }.count
                    Button { day = date } label: { Color.clear.contentShape(Rectangle()) }
                        .frame(width: cell)
                        .accessibilityLabel((Day.date(date).map { Day.long($0) } ?? date) + (count > 0 ? ", \(count) \(count == 1 ? "row" : "rows")" : ""))
                        .accessibilityAddTraits(date == picked ? .isSelected : [])
                }
            }
        }
        .frame(width: cell * 7, height: numbers + 4 + CGFloat(lanes) * 6, alignment: .topLeading)
    }

    private func title(_ picked: String, _ mode: String) -> String {
        guard let date = Day.date(picked) else { return picked }
        switch mode {
        case "week": return Habits.title(range: "week", start: Day.monday(picked), end: Day.add(Day.monday(picked), 6))
        case "day": return Day.long(date)
        default: return Day.month(date, wide: true)
        }
    }

    /// Steps a month, a week or a day. A month is entered on today when it holds it, else on its first day.
    private func move(_ picked: String, _ mode: String, by step: Int, today: String) {
        switch mode {
        case "week": day = Day.add(picked, 7 * step)
        case "day": day = Day.add(picked, step)
        default:
            let first = Habits.step(picked, range: "month", by: step)
            day = today.hasPrefix(first.prefix(7)) ? today : first
        }
    }
}

// MARK: Timeline

/// Rows as bars along a line of weeks, from when each starts to when it
/// ends. The names stay in place while the weeks scroll.
struct ScheduleView: View {
    @Environment(\.cortex) private var theme
    let table: ViewTable
    let spec: String
    let width: CGFloat
    let open: ((ViewRow) -> Void)?
    @ScaledMetric(relativeTo: .footnote) private var scale: CGFloat = 1
    @State private var position = ScrollPosition(edge: .leading)
    @State private var most = 60

    var body: some View {
        let fields = Schedule.fields(table, spec: spec)
        if let start = fields.start {
            chart(start: start, end: fields.end)
        } else {
            Quiet(icon: "chart.bar.xaxis.ascending", title: "Which property is the start date?",
                  hint: "A timeline needs a date to place its rows. Name one for it on the desktop.")
        }
    }

    private func row(_ id: String) -> ViewRow? { table.rows.first { $0.id == id } }

    private func chart(start: String, end: String?) -> some View {
        let today = Day.text(.now)
        let found = Schedule.bars(table, start: start, end: end)
        let bars = Array(found.scheduled.prefix(most))
        let axis = Schedule.axis(found.scheduled, today: today)
        let day: CGFloat = 18, line = 44 * scale, head = 22 * scale
        let names = min(min(Schedule.labelWidth(bars.map(\.title), least: 96, most: 116) * scale, width * 0.42), 200)
        let span = CGFloat(axis.days) * day
        let opening = Schedule.opening(today: Double(axis.offset(today)) * day, first: Double(found.scheduled.first.map { axis.offset($0.start) } ?? 0) * day,
                                       view: Double(width - names))
        let tags = found.scheduled.reduce(into: [(String, String?)]()) { seen, bar in
            if let tag = bar.tag, !seen.contains(where: { $0.0 == tag }) { seen.append((tag, bar.color)) }
        }

        return VStack(alignment: .leading, spacing: 8) {
            if !bars.isEmpty {
                HStack(alignment: .top, spacing: 0) {
                    VStack(alignment: .leading, spacing: 0) {
                        Color.clear.frame(height: head * 2)
                        ForEach(bars) { bar in
                            Button { if let row = row(bar.id) { open?(row) } } label: {
                                Text(bar.title).font(.footnote).lineLimit(2).multilineTextAlignment(.leading)
                                    .padding(.horizontal, 8).frame(width: names, height: line, alignment: .leading).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).disabled(open == nil)
                            .overlay(alignment: .top) { theme.border.opacity(0.6).frame(height: 1) }
                        }
                    }
                    .frame(width: names, alignment: .leading)
                    .overlay(alignment: .trailing) { theme.border.frame(width: 1) }

                    ScrollView(.horizontal) {
                        VStack(alignment: .leading, spacing: 0) {
                            HStack(spacing: 0) {
                                ForEach(Schedule.months(from: axis.start, days: axis.days), id: \.start) { month in
                                    Text(Schedule.monthLabel(month.month, month.year, width: Double(month.days) * day))
                                        .font(.caption.weight(.semibold)).foregroundStyle(theme.muted).lineLimit(1)
                                        .padding(.leading, 4).frame(width: CGFloat(month.days) * day, height: head, alignment: .leading)
                                        .overlay(alignment: .leading) { theme.border.frame(width: 1) }
                                }
                            }
                            HStack(spacing: 0) {
                                ForEach(0..<axis.weeks, id: \.self) { week in
                                    Text(String(Int(Day.add(axis.start, week * 7).suffix(2)) ?? 0)).font(.caption2).foregroundStyle(theme.muted)
                                        .padding(.leading, 4).frame(width: 7 * day, height: head, alignment: .leading)
                                }
                            }
                            ZStack(alignment: .topLeading) {
                                HStack(spacing: 0) {
                                    ForEach(0..<axis.weeks, id: \.self) { _ in
                                        Color.clear.frame(width: 7 * day).overlay(alignment: .leading) { theme.border.opacity(0.45).frame(width: 1) }
                                    }
                                }
                                ForEach(Array(bars.enumerated()), id: \.element.id) { index, bar in
                                    theme.border.opacity(0.6).frame(width: span, height: 1).offset(y: CGFloat(index) * line)
                                    Button { if let row = row(bar.id) { open?(row) } } label: { mark(bar, day: day, line: line) }
                                        .buttonStyle(.plain).disabled(open == nil)
                                        .offset(x: CGFloat(axis.offset(bar.start)) * day, y: CGFloat(index) * line)
                                        .accessibilityLabel("\(bar.title), \(Schedule.span(bar.start, bar.end))")
                                }
                                theme.accent.frame(width: 1.5).offset(x: (CGFloat(axis.offset(today)) + 0.5) * day).accessibilityHidden(true)
                            }
                            .frame(width: span, height: CGFloat(bars.count) * line, alignment: .topLeading)
                        }
                    }
                    .scrollPosition($position)
                    .onAppear { position.scrollTo(x: opening) }
                }
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay { RoundedRectangle(cornerRadius: 8).stroke(theme.border) }
            }
            if !tags.isEmpty { Flow { ForEach(tags, id: \.0) { Pill(text: $0.0, color: $0.1) } } }
            if found.scheduled.count > most { Tally(rows: found.scheduled.count, most: $most) }
            if !found.unscheduled.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    Text("Unscheduled").font(.footnote.weight(.semibold)).foregroundStyle(theme.muted).accessibilityAddTraits(.isHeader)
                    ForEach(found.unscheduled) { row in
                        Button { open?(row) } label: {
                            VStack(alignment: .leading, spacing: 1) {
                                RowTitle(table: table, row: row).font(.subheadline)
                                Text("No \(Names.inline(start)) set. Open to schedule.").font(.caption).foregroundStyle(theme.muted)
                            }
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).disabled(open == nil)
                        .overlay(alignment: .bottom) { theme.border.opacity(0.6).frame(height: 1) }
                    }
                }
            }
        }
    }

    /// A bar and its dates: inside it when they fit, beside it when not. One day is a diamond.
    private func mark(_ bar: Schedule.Bar, day: CGFloat, line: CGFloat) -> some View {
        let tint = bar.color.map { theme.pill($0) }
        let fill = tint?.fill ?? theme.accent.opacity(0.28), ink = tint?.ink ?? theme.ink
        let label = Schedule.span(bar.start, bar.end), length = CGFloat(bar.days) * day
        let inside = bar.days > 1 && Schedule.labelInside(Double(length), label)
        return HStack(spacing: 6) {
            if bar.days == 1 {
                Rectangle().fill(theme.mark(bar.color) ?? theme.accent).frame(width: 11, height: 11).rotationEffect(.degrees(45))
                    .frame(width: day, height: line)
            } else {
                RoundedRectangle(cornerRadius: 5).fill(fill).frame(width: length - 2, height: line - 18)
                    .overlay(alignment: .leading) {
                        if inside { Text(label).font(.caption2).foregroundStyle(ink).lineLimit(1).padding(.leading, 6) }
                    }
                    .frame(height: line)
            }
            if !inside { Text(label).font(.caption2).foregroundStyle(theme.muted).lineLimit(1).fixedSize() }
        }
        .contentShape(Rectangle())
    }
}

// MARK: Tracker

/// Habits against days: a list to tick today, a grid for a week or a month,
/// and a year of days shaded by how much of each was done.
struct TrackerView: View {
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    let spec: String
    let width: CGFloat
    @ScaledMetric(relativeTo: .footnote) private var scale: CGFloat = 1
    @State private var range: String?
    @State private var anchor: String?
    @State private var result: TrackerResult?
    @State private var failure: String?

    private static let ranges = ["today", "week", "month", "year"]
    private var shown: String { range ?? Self.ranges.first { $0 == Spec.plain(spec, "range") } ?? "week" }

    private struct Asked: Equatable {
        var spec, range: String
        var anchor: String?
        var revision: Int
    }

    var body: some View {
        if Spec.peek(spec, "log") == nil {
            Quiet(icon: "checkmark.circle", title: "Which collection holds the days?",
                  hint: "A tracker ticks its items into a log, one row a day. Name it for this view on the desktop.")
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Picker("Range", selection: Binding(get: { shown }, set: { range = $0; anchor = nil })) {
                    ForEach(Self.ranges, id: \.self) { Text($0.capitalized).tag($0) }
                }
                .pickerStyle(.segmented)
                if let result, result.range == shown || failure == nil {
                    header(result)
                    if result.items.isEmpty {
                        Quiet(icon: "checkmark.circle", title: "No items yet",
                              hint: "Add a row to \(Names.inline(Spec.collection(Spec.source(spec)) ?? Spec.source(spec))) and it appears here.")
                    } else {
                        switch result.range {
                        case "today": today(result)
                        case "year": year(result)
                        default: grid(result)
                        }
                    }
                } else if failure == nil {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 80)
                }
                if let failure { Quiet(icon: "checkmark.circle", title: "This tracker can’t be shown", hint: failure) }
            }
            .task(id: Asked(spec: spec, range: shown, anchor: anchor, revision: book.revision)) { await load() }
        }
    }

    private func load() async {
        var job: [String: Any] = ["spec": Spec.set(spec, "range", shown)]
        if let anchor { job["anchor"] = anchor }
        do {
            let answer: TrackerResult = try await book.query("run_tracker", job)
            result = answer
            failure = nil
        } catch is CancellationError {
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
    }

    /// Ticks or unticks one item on one day. The mark changes at once; the
    /// computer's own count follows.
    private func toggle(_ item: TrackerItem, _ index: Int) {
        guard var shown = result, let at = shown.items.firstIndex(where: { $0.id == item.id }), shown.days.indices.contains(index) else { return }
        let cell = item.cells[index], date = shown.days[index].date
        guard cell != "future" else { return }
        shown.items[at].cells[index] = Habits.toggled(cell, day: date, today: shown.today)
        result = shown
        Task {
            do {
                let _: Bool = try await book.query("tracker_toggle", [
                    "logSource": shown.logSource, "dateField": shown.dateField, "doneField": shown.doneField,
                    "date": date, "item": item.title, "on": cell != "done"])
                failure = nil
            } catch { failure = error.localizedDescription }
            await load()
        }
    }

    private func tint(_ item: TrackerItem) -> Color { theme.mark(item.color) ?? theme.accent }

    private func header(_ result: TrackerResult) -> some View {
        let (done, expected) = Habits.progress(result.days, today: result.today)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                Text(Habits.title(range: result.range, start: result.start, end: result.end)).font(.subheadline.weight(.semibold))
                    .foregroundStyle(theme.ink).lineLimit(1).minimumScaleFactor(0.75).frame(maxWidth: .infinity, alignment: .leading)
                if anchor != nil { Button("Today") { anchor = nil }.font(.footnote).frame(minHeight: 44).padding(.trailing, 6) }
                Button { anchor = Habits.step(result.anchor, range: result.range, by: -1) } label: {
                    Image(systemName: "chevron.left").frame(width: 40, height: 44)
                }.accessibilityLabel("Earlier")
                Button { anchor = Habits.step(result.anchor, range: result.range, by: 1) } label: {
                    Image(systemName: "chevron.right").frame(width: 40, height: 44)
                }.accessibilityLabel("Later")
            }
            .buttonStyle(.plain).foregroundStyle(theme.link)
            if expected > 0 {
                Text("\(done) of \(expected) · \(Int((Double(done) / Double(expected) * 100).rounded()))%")
                    .font(.caption).foregroundStyle(theme.muted).monospacedDigit()
            }
        }
    }

    /// One day as a list to tick.
    private func today(_ result: TrackerResult) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(result.items) { item in
                let cell = item.cells.first ?? "off", streak = Habits.streak(item)
                Button { toggle(item, 0) } label: {
                    HStack(spacing: 10) {
                        Image(systemName: cell == "done" ? "checkmark.circle.fill" : cell == "future" ? "circle.dotted" : "circle")
                            .font(.title3).foregroundStyle(cell == "done" ? tint(item) : theme.muted)
                        VStack(alignment: .leading, spacing: 1) {
                            Text((item.icon.map { $0 + " " } ?? "") + item.title).font(.subheadline.weight(.medium))
                                .strikethrough(cell == "done", color: theme.muted).multilineTextAlignment(.leading)
                            Text(cell == "off" ? "Not scheduled today" : streak.text).font(.caption)
                                .foregroundStyle(streak.live && cell != "off" ? theme.accent : theme.muted)
                        }
                        Spacer(minLength: 6)
                        if item.streakUnit == "weeks" {
                            Text("\(item.weekDone)/\(item.target) this week").font(.caption).foregroundStyle(theme.muted).monospacedDigit()
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(cell == "future")
                .overlay(alignment: .bottom) { theme.border.opacity(0.6).frame(height: 1) }
                .accessibilityLabel("\(item.title), \(cell == "done" ? "done" : "not done"), \(streak.text)")
                .accessibilityHint(cell == "done" ? "Unticks it" : "Ticks it")
            }
        }
    }

    /// A week or a month: a row to each habit, a column to each day. The
    /// names stay in place when the days are too many to fit.
    private func grid(_ result: TrackerResult) -> some View {
        let month = result.range == "month"
        // The grid is worked out for text of the usual size in a narrower
        // page, then drawn larger: bigger text gets bigger boxes and fewer
        // days at once. It stops growing a third up, where a week no longer fits.
        let grow = min(scale, 1.35)
        let layout = Habits.grid(Double(width / grow), days: result.days.count, month: month,
                                 nameCharacters: result.items.map(\.title.count).max() ?? 12)
        let name = CGFloat(layout.nameWidth) * grow, day = CGFloat(layout.dayWidth) * grow
        let mark = CGFloat(layout.mark) * grow, line = max(40, CGFloat(layout.mark) + 16) * scale
        let today = result.days.firstIndex { $0.date == result.today }
        let todayNumber = today.map { Int(result.days[$0].date.suffix(2)) ?? 0 } ?? -9

        let days = VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                ForEach(Array(result.days.enumerated()), id: \.offset) { index, one in
                    let number = Int(one.date.suffix(2)) ?? 0
                    VStack(spacing: 0) {
                        Text(Habits.weekday(one.date, short: !layout.longDays)).font(.caption2)
                        if layout.allNumbers || Habits.majorDay(number, isToday: index == today, today: todayNumber) {
                            Text("\(number)").font(.caption2.weight(index == today ? .bold : .regular)).monospacedDigit()
                        }
                    }
                    .foregroundStyle(index == today ? theme.accent : theme.muted)
                    .lineLimit(1).minimumScaleFactor(0.6).frame(width: day, height: 34 * scale)
                }
            }
            .accessibilityHidden(true)
            ForEach(result.items) { item in
                HStack(spacing: 0) {
                    ForEach(Array(item.cells.enumerated()), id: \.offset) { index, cell in
                        Button { toggle(item, index) } label: {
                            box(cell, size: mark, tint: tint(item)).frame(width: day, height: line).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).disabled(cell == "future")
                        .accessibilityLabel("\(item.title), \(Day.date(result.days[index].date).map { Day.long($0) } ?? ""), \(Self.words[cell] ?? cell)")
                    }
                }
                .overlay(alignment: .top) { theme.border.opacity(0.6).frame(height: 1) }
            }
            HStack(spacing: 0) {
                ForEach(Array(result.days.enumerated()), id: \.offset) { _, one in
                    Text(one.expected > 0 || one.done > 0 ? "\(one.done)" : "").font(.caption2).monospacedDigit()
                        .foregroundStyle(one.perfect ? theme.accent : theme.muted).frame(width: day, height: 26 * scale)
                }
            }
            .overlay(alignment: .top) { theme.border.frame(height: 1) }
            .accessibilityHidden(true)
        }

        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    Color.clear.frame(height: 34 * scale)
                    ForEach(result.items) { item in
                        Text((item.icon.map { $0 + " " } ?? "") + item.title).font(.footnote).lineLimit(2)
                            .frame(width: name - 6, height: line, alignment: .leading)
                            .overlay(alignment: .top) { theme.border.opacity(0.6).frame(height: 1) }
                    }
                    Text("Done").font(.caption2).foregroundStyle(theme.muted).frame(width: name - 6, height: 26 * scale, alignment: .leading)
                        .overlay(alignment: .top) { theme.border.frame(height: 1) }
                }
                .frame(width: name, alignment: .leading)
                if layout.scrolls {
                    ScrollView(.horizontal) { days.padding(.horizontal, CGFloat(layout.edge) * grow) }
                        .defaultScrollAnchor(today.map { UnitPoint(x: Double($0) / Double(max(1, result.days.count - 1)), y: 0) } ?? .leading)
                } else {
                    days
                    if layout.streak || layout.week {
                        VStack(alignment: .trailing, spacing: 0) {
                            Color.clear.frame(height: 34 * scale)
                            ForEach(result.items) { item in
                                HStack(spacing: 8) {
                                    if layout.week { Text("\(item.weekDone)/\(item.target)") }
                                    if layout.streak { Label("\(item.currentStreak)", systemImage: "flame").labelStyle(.titleAndIcon) }
                                }
                                .font(.caption).foregroundStyle(theme.muted).monospacedDigit().frame(height: line)
                                .accessibilityLabel(Habits.streak(item).text)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .trailing)
                    }
                }
            }
            Flow(spacing: 10) {
                ForEach(["done", "pending", "missed", "free", "off"], id: \.self) { cell in
                    HStack(spacing: 4) {
                        box(cell, size: 12, tint: theme.accent)
                        Text(Self.words[cell]?.capitalized ?? cell).font(.caption2).foregroundStyle(theme.muted)
                    }
                }
            }
            .accessibilityHidden(true)
        }
    }

    private static let words = ["done": "done", "pending": "due today", "missed": "missed", "free": "any day", "off": "not scheduled",
                                "future": "not yet"]

    /// One day of one habit.
    @ViewBuilder private func box(_ cell: String, size: CGFloat, tint: Color) -> some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.28)
        switch cell {
        case "done":
            shape.fill(tint).frame(width: size, height: size)
                .overlay { if size >= 16 { Image(systemName: "checkmark").font(.system(size: size * 0.5, weight: .bold)).foregroundStyle(theme.panel) } }
        case "pending": shape.stroke(tint, lineWidth: 1.5).frame(width: size, height: size)
        case "missed": shape.fill(theme.late.opacity(0.22)).frame(width: size, height: size)
        case "free": shape.stroke(theme.muted.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [2, 2])).frame(width: size, height: size)
        case "off": Circle().fill(theme.muted.opacity(0.35)).frame(width: 4, height: 4).frame(width: size, height: size)
        default: shape.stroke(theme.border.opacity(0.6), lineWidth: 1).frame(width: size, height: size)
        }
    }

    /// A year at a glance: every day shaded by how much of it was done, then
    /// the same for each habit in its own colour. Nothing is ticked here.
    private func year(_ result: TrackerResult) -> some View {
        let weeks = Int((Double(result.days.count) / 7).rounded(.up))
        let gap: CGFloat = width >= 600 ? 3 : 1.5
        let cell = min(22, (width - CGFloat(weeks - 1) * gap) / CGFloat(max(1, weeks)))
        let today = result.days.firstIndex { $0.date == result.today }
        let shades = [theme.active, theme.accent.opacity(0.3), theme.accent.opacity(0.5), theme.accent.opacity(0.75), theme.accent]
        let off = theme.active.opacity(0.4), ahead = theme.border.opacity(0.25)
        let all = result.days.map { one -> Color in
            if one.date > result.today { return ahead }
            return Habits.level(one.done, one.expected).map { shades[$0] } ?? off
        }
        // A month is a little over four columns: where its name would not fit that, every other one is named.
        let every = 4.3 * (cell + gap) < 30 * scale ? 2 : 1
        let months = Habits.monthColumns(result.days.map(\.date)).enumerated().filter { $0.offset % every == 0 }.map(\.element)
        let names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        return VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                ZStack(alignment: .topLeading) {
                    ForEach(months, id: \.column) { month in
                        Text(names[month.month - 1]).font(.caption2).foregroundStyle(theme.muted).fixedSize()
                            .offset(x: CGFloat(month.column) * (cell + gap))
                    }
                }
                .frame(width: width, height: 14 * scale, alignment: .topLeading).clipped().accessibilityHidden(true)
                Heat(fills: all, today: today, cell: cell, gap: gap, ring: theme.ink)
                    .accessibilityLabel("Every item, day by day")
            }
            ForEach(result.items) { item in
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline) {
                        Text((item.icon.map { $0 + " " } ?? "") + item.title).font(.footnote.weight(.medium))
                        Spacer()
                        Text("\(item.rangeDone) of \(item.rangeExpected)").font(.caption).foregroundStyle(theme.muted).monospacedDigit()
                    }
                    Heat(fills: item.cells.map { $0 == "done" ? tint(item) : $0 == "off" ? off : $0 == "future" ? ahead : theme.active },
                         today: today, cell: cell, gap: gap, ring: theme.ink)
                        .accessibilityHidden(true)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// A year of days, a column to a week from its Monday down.
private struct Heat: View {
    let fills: [Color]
    let today: Int?
    let cell: CGFloat
    let gap: CGFloat
    let ring: Color

    var body: some View {
        let weeks = Int((Double(fills.count) / 7).rounded(.up))
        Canvas { context, _ in
            for (index, fill) in fills.enumerated() {
                let box = CGRect(x: CGFloat(index / 7) * (cell + gap), y: CGFloat(index % 7) * (cell + gap), width: cell, height: cell)
                let shape = Path(roundedRect: box, cornerRadius: cell * 0.22)
                context.fill(shape, with: .color(fill))
                if index == today { context.stroke(shape, with: .color(ring), lineWidth: 1) }
            }
        }
        .frame(width: CGFloat(weeks) * (cell + gap) - gap, height: 7 * (cell + gap) - gap)
    }
}
