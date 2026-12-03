abstract final class ApiConfig {
  static const String baseUrl = String.fromEnvironment(
    "API_BASE_URL",
    defaultValue: "https://jeevika-api.jeevika-health.workers.dev/api/v1",
  );
}
