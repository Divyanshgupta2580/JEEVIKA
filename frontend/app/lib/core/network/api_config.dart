import "package:flutter/foundation.dart";

abstract final class ApiConfig {
  static const String _configuredBaseUrl = String.fromEnvironment(
    "API_BASE_URL",
  );
  static const String _defaultBaseUrl =
      "https://jeevika-api.jeevika-health.workers.dev/api/v1";

  static const String baseUrl = _configuredBaseUrl != ""
      ? _configuredBaseUrl
      : _defaultBaseUrl;

  /// Resolves same-origin `/api/v1` on web when `API_BASE_URL` was not pinned
  /// at compile time, keeping Worker `connect-src 'self'` CSP intact on any host.
  static String resolveFor({required bool isWeb, Uri? pageUri}) {
    if (_configuredBaseUrl.isNotEmpty) return _configuredBaseUrl;
    if (isWeb &&
        pageUri != null &&
        (pageUri.scheme == "http" || pageUri.scheme == "https") &&
        pageUri.host.isNotEmpty) {
      return "${pageUri.origin}/api/v1";
    }
    return _defaultBaseUrl;
  }

  static String get resolvedBaseUrl =>
      resolveFor(isWeb: kIsWeb, pageUri: Uri.base);
}
