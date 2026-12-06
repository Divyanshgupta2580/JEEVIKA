import "dart:convert";
import "package:flutter/foundation.dart";
import "package:flutter_secure_storage/flutter_secure_storage.dart";
import "package:http/http.dart" as http;
import "package:shared_preferences/shared_preferences.dart";
import "../../../../core/network/api_config.dart";
import "../models/auth_models.dart";

class AuthRepository {
  static const _legacySessionKey = "jeevika_auth_session_v1";
  static const _nativeTokenKey = "jeevika_patient_session_token_v2";
  static const _nativeRestoreKey = "jeevika_native_session_restore_v2";
  static const _enableNativePersistence = bool.fromEnvironment(
    "JEEVIKA_NATIVE_SESSION_PERSISTENCE",
  );
  final FlutterSecureStorage? _secureStorage;
  AuthSession? _session;
  Future<void> _pendingStorage = Future.value();
  int _revision = 0;

  AuthRepository({FlutterSecureStorage? secureStorage})
    : _secureStorage = secureStorage ?? _platformStorage();

  static FlutterSecureStorage? _platformStorage() {
    if (!_enableNativePersistence || kIsWeb) return null;
    if (defaultTargetPlatform != TargetPlatform.android &&
        defaultTargetPlatform != TargetPlatform.iOS) {
      return null;
    }
    return const FlutterSecureStorage(
      iOptions: IOSOptions(
        accessibility: KeychainAccessibility.unlocked_this_device,
      ),
    );
  }

  Future<AuthSession?> restoreSession() async {
    final revision = _revision;
    try {
      await _pendingStorage;
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_legacySessionKey);
      await _purgeLegacyProfiles(prefs);
      final current = _session;
      final token =
          current?.token ??
          (prefs.getBool(_nativeRestoreKey) == true
              ? await _secureStorage?.read(key: _nativeTokenKey)
              : null);
      if (token == null || token.isEmpty || revision != _revision) return null;
      final verified = await _verifySession(token, revision, current);
      if (revision != _revision) return null;
      _session = verified;
      return verified;
    } catch (_) {
      debugPrint("Could not restore the patient session.");
      return null;
    }
  }

  Future<AuthSession?> _verifySession(
    String token,
    int revision, [
    AuthSession? expected,
  ]) async {
    if (token.isEmpty) return null;
    final response = await _readSession(token);
    if (_sessionRejected(response)) {
      if (revision == _revision) await clearSession();
      return null;
    }
    if (response.statusCode != 200) return null;

    final result = jsonDecode(response.body) as Map<String, dynamic>;
    final id = result["patientId"];
    final expiry = DateTime.tryParse(result["expiresAt"]?.toString() ?? "");
    if (result["success"] != true ||
        id is! String ||
        id.isEmpty ||
        (expected != null && id != expected.patientId) ||
        expiry == null ||
        !expiry.isAfter(DateTime.now())) {
      if (revision == _revision) await clearSession();
      return null;
    }
    if (expected != null) return expected.copyWith(expiresAt: expiry);
    final patient = result["patient"];
    if (patient is! Map<String, dynamic> || patient["id"] != id) return null;
    return AuthSession(
      token: token,
      patientId: id,
      patientName: patient["name"]?.toString() ?? "Jeevika Patient",
      phone: patient["phone"]?.toString() ?? "",
      email: patient["email"]?.toString(),
      abhaNumber: patient["abhaNumber"]?.toString(),
      onboardingComplete: result["onboardingComplete"] == true,
      expiresAt: expiry,
    );
  }

  Future<http.Response> _readSession(String token) => http
      .get(
        Uri.parse("${ApiConfig.resolvedBaseUrl}/auth/patient/me"),
        headers: {"Authorization": "Bearer $token"},
      )
      .timeout(const Duration(seconds: 6));

  bool _sessionRejected(http.Response response) =>
      response.statusCode == 401 || response.statusCode == 403;

  Future<bool> isSessionRejected(String token) async {
    try {
      return _sessionRejected(await _readSession(token));
    } catch (_) {
      return false;
    }
  }

  Future<AuthSession> _saveVerifiedSession(
    AuthSession session,
    int revision,
  ) async {
    if (revision != _revision) {
      throw Exception("The patient session changed.");
    }
    final verified = await _verifySession(session.token, revision, session);
    if (verified == null || revision != _revision) {
      throw Exception("The patient session could not be verified.");
    }
    await saveSession(verified);
    return verified;
  }

  Future<void> _store(Future<void> Function() operation) {
    return _pendingStorage = _pendingStorage.then((_) async {
      try {
        await operation();
      } catch (_) {
        debugPrint("Native session storage could not be updated.");
      }
    });
  }

  Future<void> saveSession(AuthSession session) async {
    _revision++;
    _session = session;
    final storage = _secureStorage;
    if (storage == null) return;
    await _store(() async {
      final prefs = await SharedPreferences.getInstance();
      if (!await prefs.setBool(_nativeRestoreKey, false)) return;
      await storage.write(key: _nativeTokenKey, value: session.token);
      await prefs.setBool(_nativeRestoreKey, true);
    });
  }

  Future<void> clearSession() async {
    _revision++;
    _session = null;
    await _store(() async {
      try {
        final prefs = await SharedPreferences.getInstance();
        await prefs.remove(_nativeRestoreKey);
        await prefs.remove(_legacySessionKey);
        await _purgeLegacyProfiles(prefs);
      } finally {
        await _secureStorage?.delete(key: _nativeTokenKey);
      }
    });
  }

  Future<void> _purgeLegacyProfiles(SharedPreferences prefs) async {
    for (final key in prefs.getKeys()) {
      if (key == "jeevika_active_profile_v1" ||
          key.startsWith("jeevika_user_profile_")) {
        if (!await prefs.remove(key)) {
          throw StateError("Could not remove legacy patient profile storage.");
        }
      }
    }
  }

  Future<AuthSession> login({
    required String identifier,
    required String password,
  }) async {
    final clearing = clearSession();
    final revision = _revision;
    await clearing;
    final uri = Uri.parse("${ApiConfig.resolvedBaseUrl}/auth/patient/login");
    final response = await http
        .post(
          uri,
          headers: {"Content-Type": "application/json"},
          body: jsonEncode({"identifier": identifier, "password": password}),
        )
        .timeout(const Duration(seconds: 10));

    final data = jsonDecode(response.body) as Map<String, dynamic>;

    if (response.statusCode == 200 && data["success"] == true) {
      final token = data["token"]?.toString() ?? "";
      final p = data["patient"] as Map<String, dynamic>? ?? {};
      final patientId = p["id"];
      if (token.isEmpty || patientId is! String || patientId.isEmpty) {
        throw Exception("The server did not issue a patient session.");
      }
      final isOnboarded = data["onboardingComplete"] == true;

      final session = AuthSession(
        token: token,
        expiresAt: DateTime.tryParse(data["expiresAt"]?.toString() ?? ""),
        patientId: patientId,
        patientName: p["name"]?.toString() ?? "Jeevika Patient",
        phone: p["phone"]?.toString() ?? identifier,
        email: p["email"]?.toString(),
        abhaNumber: p["abhaNumber"]?.toString(),
        onboardingComplete: isOnboarded,
      );

      return _saveVerifiedSession(session, revision);
    } else {
      throw Exception(
        data["error"]?.toString() ?? "Login failed. Please check credentials.",
      );
    }
  }

  Future<AuthSession> signup({
    required String name,
    required String phone,
    required String password,
    required String dob,
    required String sex,
    String? email,
    String? abhaNumber,
    String preferredLang = "hi",
  }) async {
    final clearing = clearSession();
    final revision = _revision;
    await clearing;
    final uri = Uri.parse("${ApiConfig.resolvedBaseUrl}/auth/patient/signup");
    final payload = <String, dynamic>{
      "name": name,
      "phone": phone,
      "password": password,
      "dob": dob,
      "sex": sex,
      "preferredLang": preferredLang,
    };
    if (email != null && email.trim().isNotEmpty) {
      payload["email"] = email.trim();
    }
    if (abhaNumber != null && abhaNumber.trim().isNotEmpty) {
      payload["abhaNumber"] = abhaNumber.trim();
    }

    final response = await http
        .post(
          uri,
          headers: {"Content-Type": "application/json"},
          body: jsonEncode(payload),
        )
        .timeout(const Duration(seconds: 10));

    final data = jsonDecode(response.body) as Map<String, dynamic>;

    if (response.statusCode == 201 && data["success"] == true) {
      final token = data["token"]?.toString() ?? "";
      final p = data["patient"] as Map<String, dynamic>? ?? {};
      final patientId = p["id"];
      if (token.isEmpty || patientId is! String || patientId.isEmpty) {
        throw Exception("The server did not issue a patient session.");
      }

      final session = AuthSession(
        token: token,
        expiresAt: DateTime.tryParse(data["expiresAt"]?.toString() ?? ""),
        patientId: patientId,
        patientName: p["name"]?.toString() ?? name,
        phone: p["phone"]?.toString() ?? phone,
        email: email,
        abhaNumber: abhaNumber,
        onboardingComplete: false,
      );

      return _saveVerifiedSession(session, revision);
    } else {
      throw Exception(data["error"]?.toString() ?? "Registration failed.");
    }
  }

  Future<void> logout(String token) async {
    await clearSession();
    try {
      final uri = Uri.parse("${ApiConfig.resolvedBaseUrl}/auth/patient/logout");
      await http
          .post(
            uri,
            headers: {
              "Authorization": "Bearer $token",
              "Content-Type": "application/json",
            },
          )
          .timeout(const Duration(seconds: 5));
    } catch (_) {}
  }
}
