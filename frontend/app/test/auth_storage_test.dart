import "package:flutter_test/flutter_test.dart";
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
}
