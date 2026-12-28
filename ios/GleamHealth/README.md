# Gleam Health

The iOS host can use `HealthReader` to request read access, load workouts by start date and load daily activity summaries. Date ranges include the start and exclude the end. Missing records can mean access was declined.

Add the HealthKit capability and a user-facing `NSHealthShareUsageDescription` in the host before using this package. Request access only in response to a user action. Gate reads by app identity in the host and keep data on device. No permission to save workouts is requested.
