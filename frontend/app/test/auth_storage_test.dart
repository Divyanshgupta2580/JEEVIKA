import "dart:convert";
import "package:flutter_secure_storage/flutter_secure_storage.dart";
import "package:flutter_test/flutter_test.dart";
import "package:http/http.dart" as http;
import "package:http/testing.dart";
import "package:shared_preferences/shared_preferences.dart";
import "package:kiosk_app/features/auth/data/models/auth_models.dart";
import "package:kiosk_app/features/auth/data/repositories/auth_repository.dart";

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    "removes obsolete session data and keeps new credentials out of preferences",
    () async {
      const key = "jeevika_auth_session_v1";
      SharedPreferences.setMockInitialValues({key: '{"token":"old-fixture"}'});
      final repository = AuthRepository();
      expect(await repository.restoreSession(), isNull);
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.containsKey(key), isFalse);
      await repository.saveSession(
        const AuthSession(
          token: "synthetic-session",
          patientId: "synthetic-patient",
          patientName: "Synthetic Patient",
          phone: "",
        ),
      );
      expect(prefs.containsKey(key), isFalse);
      await repository.clearSession();
      expect(await repository.restoreSession(), isNull);
    },
  );
  test(
    "restores only the native token and clears it after server revocation",
    () async {
      SharedPreferences.setMockInitialValues({});
      FlutterSecureStorage.setMockInitialValues({});
      const secureStorage = FlutterSecureStorage();
      const token = "synthetic-native-token";
      final original = AuthRepository(secureStorage: secureStorage);
      await original.saveSession(
        const AuthSession(
          token: token,
          patientId: "synthetic-patient",
          patientName: "Unsaved Synthetic Profile",
          phone: "",
        ),
      );
      expect((await secureStorage.readAll()).values, [token]);
      final restored = AuthRepository(secureStorage: secureStorage);
      var revoked = false;
      await http.runWithClient(
        () async {
          expect(
            (await restored.restoreSession())?.patientName,
            "Verified Synthetic Profile",
          );
          revoked = true;
          expect(await restored.restoreSession(), isNull);
          expect(await secureStorage.readAll(), isEmpty);
        },
        () => MockClient((request) async {
          expect(request.url.path, endsWith("/auth/patient/me"));
          expect(request.headers["Authorization"], "Bearer $token");
          if (revoked) return http.Response("{}", 401);
          return http.Response(
            jsonEncode({
              "success": true,
              "patientId": "synthetic-patient",
              "expiresAt": DateTime.now()
                  .add(const Duration(minutes: 10))
                  .toIso8601String(),
              "patient": {
                "id": "synthetic-patient",
                "name": "Verified Synthetic Profile",
              },
            }),
            200,
          );
        }),
      );
    },
  );
}
