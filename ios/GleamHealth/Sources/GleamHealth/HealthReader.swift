import Foundation
import HealthKit

/// Local, read-only access for the native host. Call only for an explicitly authorized app.
@MainActor
public final class HealthReader {
    public enum Failure: Error { case unavailable, invalidRange }
    public struct Workout: Encodable, Sendable {
        public let id: UUID
        public let activity: UInt
        public let start: Date
        public let end: Date
        public let durationSeconds: TimeInterval
    }
    public struct Activity: Encodable, Sendable {
        public let day: Date
        public let activeKilocalories: Double
        public let exerciseMinutes: Double
        public let standHours: Double
    }

    private let store = HKHealthStore()
    public init() {}

    /// Completion means that the permission sheet finished. An empty query is ambiguous.
    public func requestReadAccess() async throws {
        guard HKHealthStore.isHealthDataAvailable() else { throw Failure.unavailable }
        try await store.requestAuthorization(toShare: [], read: [
            HKObjectType.workoutType(), HKObjectType.activitySummaryType()
        ])
    }

    /// Half-open range by start time, in chronological order.
    public func workouts(from start: Date, until end: Date) async throws -> [Workout] {
        guard start < end else { throw Failure.invalidRange }
        guard HKHealthStore.isHealthDataAvailable() else { throw Failure.unavailable }
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
        let query = HKSampleQueryDescriptor(
            predicates: [.workout(predicate)], sortDescriptors: [SortDescriptor(\HKWorkout.startDate)]
        )
        return try await query.result(for: store).filter { $0.startDate < end }.map {
            Workout(id: $0.uuid, activity: $0.workoutActivityType.rawValue,
                    start: $0.startDate, end: $0.endDate, durationSeconds: $0.duration)
        }
    }

    /// Local calendar days, including the first day and excluding the last day.
    public func activity(from first: Date, until end: Date, calendar: Calendar = .current) async throws -> [Activity] {
        let start = calendar.startOfDay(for: first)
        let limit = calendar.startOfDay(for: end)
        guard start < limit, let last = calendar.date(byAdding: .day, value: -1, to: limit)
        else { throw Failure.invalidRange }
        guard HKHealthStore.isHealthDataAvailable() else { throw Failure.unavailable }
        let fields: Set<Calendar.Component> = [.calendar, .era, .year, .month, .day]
        let predicate = HKQuery.predicate(
            forActivitySummariesBetweenStart: calendar.dateComponents(fields, from: start),
            end: calendar.dateComponents(fields, from: last)
        )
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKActivitySummaryQuery(predicate: predicate) { _, summaries, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                let days = (summaries ?? []).compactMap { summary -> Activity? in
                    guard let day = calendar.date(from: summary.dateComponents(for: calendar)) else { return nil }
                    return Activity(day: day,
                                    activeKilocalories: summary.activeEnergyBurned.doubleValue(for: .kilocalorie()),
                                    exerciseMinutes: summary.appleExerciseTime.doubleValue(for: .minute()),
                                    standHours: summary.appleStandHours.doubleValue(for: .count()))
                }
                continuation.resume(returning: days.sorted { $0.day < $1.day })
            }
            store.execute(query)
        }
    }
}
