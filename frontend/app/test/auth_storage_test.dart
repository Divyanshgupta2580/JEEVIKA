import "dart:async";
import "dart:convert";
import "package:flutter_riverpod/flutter_riverpod.dart";
import "package:flutter_secure_storage/flutter_secure_storage.dart";
import "package:flutter_test/flutter_test.dart";
import "package:http/http.dart" as http;
import "package:http/testing.dart";
import "package:shared_preferences/shared_preferences.dart";
import "package:kiosk_app/features/auth/data/models/auth_models.dart";
import "package:kiosk_app/features/auth/data/repositories/auth_repository.dart";
import "package:kiosk_app/features/auth/presentation/providers/auth_provider.dart";

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test("restoration removes every legacy patient profile", () async {
    SharedPreferences.setMockInitialValues({
      "jeevika_user_profile_synthetic-a": '{"name":"Synthetic A"}',
      "jeevika_user_profile_synthetic-b": '{"name":"Synthetic B"}',
      "jeevika_active_profile_v1": '{"name":"Synthetic B"}',
      "unrelated-setting": "preserved",
    });
    expect(await AuthRepository().restoreSession(), isNull);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getKeys(), {"unrelated-setting"});
  });

  test("schedules long patient sessions within browser timer limits", () async {
    SharedPreferences.setMockInitialValues({});
    final expiry = DateTime.now().add(const Duration(days: 30));
    final timers = <Duration>[];
    await runZoned(
      () => http.runWithClient(
        () async {
          final container = ProviderContainer();
          try {
            final auth = container.read(authProvider.notifier);
            expect(await auth.login("synthetic-account", "fixture"), isTrue);
            final state = container.read(authProvider);
            expect(state.session?.expiresAt, expiry);
            expect(state.isAuthenticated, isTrue);
            expect(
              timers.where((duration) => duration > const Duration(hours: 23)),
              [const Duration(days: 1)],
            );
          } finally {
            container.dispose();
          }
        },
        () => MockClient(
          (_) async => http.Response(
            jsonEncode({
              "success": true,
              "token": "synthetic-session",
              "patientId": "synthetic-patient",
              "expiresAt": expiry.toIso8601String(),
              "patient": {"id": "synthetic-patient"},
            }),
            200,
          ),
        ),
      ),
      zoneSpecification: ZoneSpecification(
        createTimer: (self, parent, zone, duration, callback) {
          timers.add(duration);
          return parent.createTimer(zone, duration, callback);
        },
      ),
    );
  });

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
