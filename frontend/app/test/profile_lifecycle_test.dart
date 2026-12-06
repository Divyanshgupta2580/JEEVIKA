import "dart:async";
import "dart:convert";

import "package:flutter_riverpod/flutter_riverpod.dart";
import "package:flutter_secure_storage/flutter_secure_storage.dart";
import "package:flutter_test/flutter_test.dart";
import "package:http/http.dart" as http;
import "package:http/testing.dart";
import "package:kiosk_app/features/auth/data/repositories/auth_repository.dart";
import "package:kiosk_app/features/auth/presentation/providers/auth_provider.dart";
import "package:kiosk_app/features/onboarding/data/models/user_profile_model.dart";
import "package:kiosk_app/features/onboarding/data/repositories/user_profile_repository.dart";
import "package:kiosk_app/features/onboarding/presentation/providers/user_profile_provider.dart";
import "package:shared_preferences/shared_preferences.dart";

const _legacyKey = "jeevika_active_profile_v1";
const _legacyPatientKey = "jeevika_user_profile_synthetic-a";

class _Profiles extends UserProfileRepository {
  final requests = <String, Completer<UserProfile?>>{};
  final writes = Completer<void>();

  @override
  Future<UserProfile?> fetchAndSyncProfile({
    required UserProfile profile,
    required String token,
  }) {
    return requests.putIfAbsent(token, () => Completer<UserProfile?>()).future;
  }

  @override
  Future<void> syncProfileToBackend(UserProfile profile, String token) =>
      writes.future;
}

UserProfile _profile(String account) => UserProfile(
  patientId: "synthetic-$account",
  name: "Synthetic $account",
  phone: "",
  dob: "2000-01-01",
  address: "Synthetic address $account",
);

http.Response _verified(String account, {DateTime? expiresAt}) => http.Response(
  jsonEncode({
    "success": true,
    "token": "synthetic-token-$account",
    "patientId": "synthetic-$account",
    "patient": {"id": "synthetic-$account", "name": "Synthetic $account"},
    "expiresAt": (expiresAt ?? DateTime.now().add(const Duration(minutes: 15)))
        .toIso8601String(),
  }),
  200,
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({
      _legacyKey: '{"name":"Legacy synthetic profile"}',
      _legacyPatientKey: '{"name":"Legacy synthetic profile"}',
    });
    FlutterSecureStorage.setMockInitialValues({});
  });

  test("a rejected profile write never writes plaintext preferences", () async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_legacyKey);
    await prefs.remove(_legacyPatientKey);
    // Without an active session the transport rejects before connecting.
    await UserProfileRepository().syncProfileToBackend(_profile("a"), "stale");
    expect(prefs.getKeys(), isEmpty);
  });

  test(
    "a rejected session after profile transport failure clears device state",
    () async {
      var revoked = false;
      final profiles = _Profiles();
      const native = FlutterSecureStorage();
      await http.runWithClient(
        () async {
          final container = ProviderContainer(
            overrides: [
              authRepositoryProvider.overrideWithValue(
                AuthRepository(secureStorage: native),
              ),
              userProfileRepositoryProvider.overrideWithValue(profiles),
            ],
          );
          addTearDown(container.dispose);
          final auth = container.read(authProvider.notifier);
          final profile = container.read(userProfileProvider.notifier);
          await auth.ready;
          expect(await auth.login("a", "fixture"), isTrue);
          final loading = profile.loadProfile(
            "synthetic-a",
            "synthetic-token-a",
          );
          expect(
            container.read(userProfileProvider).profile.name,
            "Synthetic a",
          );
          revoked = true;
          profiles.requests["synthetic-token-a"]!.complete(null);
          await loading;
          expect(container.read(authProvider).session, isNull);
          expect(
            container.read(userProfileProvider).profile.name,
            isNot("Synthetic a"),
          );
          expect(await native.readAll(), isEmpty);
        },
        () => MockClient((request) async {
          if (revoked && request.url.path.endsWith("/me")) {
            return http.Response("{}", 401);
          }
          return _verified("a");
        }),
      );
    },
  );

  test(
    "switching accounts discards delayed profile reads and writes",
    () async {
      final profiles = _Profiles();
      await http.runWithClient(
        () async {
          final container = ProviderContainer(
            overrides: [
              userProfileRepositoryProvider.overrideWithValue(profiles),
            ],
          );
          addTearDown(container.dispose);
          final auth = container.read(authProvider.notifier);
          final profile = container.read(userProfileProvider.notifier);
          await auth.ready;
          expect(await auth.login("a", "fixture"), isTrue);
          final loadA = profile.loadProfile("synthetic-a", "synthetic-token-a");
          final saveA = profile.saveCompleteOnboarding(_profile("a"));
          expect(await auth.login("b", "fixture"), isTrue);
          final loadB = profile.loadProfile("synthetic-b", "synthetic-token-b");
          profiles.requests["synthetic-token-b"]!.complete(_profile("b"));
          await loadB;
          profiles.requests["synthetic-token-a"]!.complete(_profile("a"));
          profiles.writes.complete();
          await loadA;
          expect(await saveA, isFalse);
          expect(
            container.read(userProfileProvider).profile.address,
            "Synthetic address b",
          );
          expect(
            container.read(authProvider).session?.onboardingComplete,
            isFalse,
          );
          final prefs = await SharedPreferences.getInstance();
          expect(prefs.containsKey(_legacyKey), isFalse);
          expect(prefs.containsKey(_legacyPatientKey), isFalse);
        },
        () => MockClient((request) async {
          if (request.url.path.endsWith("/login")) {
            final account =
                (jsonDecode(request.body) as Map)["identifier"] as String;
            return _verified(account);
          }
          final account = request.headers["Authorization"]!.split("-").last;
          return _verified(account);
        }),
      );
    },
  );

  test(
    "logout clears state before an interrupted server logout and restart",
    () async {
      final profiles = _Profiles();
      final logoutArrived = Completer<void>();
      final logoutResponse = Completer<http.Response>();
      const native = FlutterSecureStorage();
      await http.runWithClient(
        () async {
          final container = ProviderContainer(
            overrides: [
              authRepositoryProvider.overrideWithValue(
                AuthRepository(secureStorage: native),
              ),
              userProfileRepositoryProvider.overrideWithValue(profiles),
            ],
          );
          addTearDown(container.dispose);
          final auth = container.read(authProvider.notifier);
          final profile = container.read(userProfileProvider.notifier);
          await auth.ready;
          expect(await auth.login("a", "fixture"), isTrue);
          final loading = profile.loadProfile(
            "synthetic-a",
            "synthetic-token-a",
          );
          profiles.requests["synthetic-token-a"]!.complete(_profile("a"));
          await loading;
          expect(
            container.read(userProfileProvider).profile.address,
            "Synthetic address a",
          );
          final logout = auth.logout();
          expect(container.read(userProfileProvider).profile.address, isNull);
          await logoutArrived.future;
          expect(await native.readAll(), isEmpty);
          expect(
            await AuthRepository(secureStorage: native).restoreSession(),
            isNull,
          );
          logoutResponse.completeError(
            http.ClientException("Synthetic interruption"),
          );
          await logout;
          expect(container.read(authProvider).session, isNull);
          final prefs = await SharedPreferences.getInstance();
          expect(prefs.getKeys(), isEmpty);
        },
        () => MockClient((request) async {
          if (request.url.path.endsWith("/logout")) {
            logoutArrived.complete();
            return logoutResponse.future;
          }
          return _verified("a");
        }),
      );
    },
  );

  test("failed authentication invalidates the prior profile", () async {
    final profiles = _Profiles();
    await http.runWithClient(
      () async {
        final container = ProviderContainer(
          overrides: [
            userProfileRepositoryProvider.overrideWithValue(profiles),
          ],
        );
        addTearDown(container.dispose);
        final auth = container.read(authProvider.notifier);
        final profile = container.read(userProfileProvider.notifier);
        await auth.ready;
        expect(await auth.login("a", "fixture"), isTrue);
        final loading = profile.loadProfile("synthetic-a", "synthetic-token-a");
        profiles.requests["synthetic-token-a"]!.complete(_profile("a"));
        await loading;
        expect(await auth.login("b", "invalid"), isFalse);
        expect(container.read(authProvider).isAuthenticated, isFalse);
        expect(container.read(userProfileProvider).profile.address, isNull);
      },
      () => MockClient((request) async {
        if (request.url.path.endsWith("/login") &&
            (jsonDecode(request.body) as Map)["identifier"] == "b") {
          return http.Response('{"success":false}', 401);
        }
        return _verified("a");
      }),
    );
  });

  test(
    "logout cancels a delayed login before credentials can be stored",
    () async {
      final loginArrived = Completer<void>();
      final loginResponse = Completer<http.Response>();
      const native = FlutterSecureStorage();
      await http.runWithClient(
        () async {
          final container = ProviderContainer(
            overrides: [
              authRepositoryProvider.overrideWithValue(
                AuthRepository(secureStorage: native),
              ),
            ],
          );
          addTearDown(container.dispose);
          final auth = container.read(authProvider.notifier);
          await auth.ready;
          final login = auth.login("a", "fixture");
          await loginArrived.future;
          await auth.logout();
          loginResponse.complete(_verified("a"));
          expect(await login, isFalse);
          expect(container.read(authProvider).session, isNull);
          expect(await native.readAll(), isEmpty);
        },
        () => MockClient((request) async {
          expect(request.url.path, endsWith("/login"));
          loginArrived.complete();
          return loginResponse.future;
        }),
      );
    },
  );

  test("expired sessions reset the previously loaded profile", () async {
    final expiring = DateTime.now().add(const Duration(milliseconds: 350));
    final logoutArrived = Completer<void>();
    final profiles = _Profiles();
    await http.runWithClient(
      () async {
        final container = ProviderContainer(
          overrides: [
            userProfileRepositoryProvider.overrideWithValue(profiles),
          ],
        );
        addTearDown(container.dispose);
        final auth = container.read(authProvider.notifier);
        final profile = container.read(userProfileProvider.notifier);
        await auth.ready;
        expect(await auth.login("a", "fixture"), isTrue);
        final loading = profile.loadProfile("synthetic-a", "synthetic-token-a");
        profiles.requests["synthetic-token-a"]!.complete(_profile("a"));
        await loading;
        expect(container.read(userProfileProvider).profile.address, isNotNull);
        await logoutArrived.future;
        expect(container.read(authProvider).session, isNull);
        expect(container.read(userProfileProvider).profile.address, isNull);
      },
      () => MockClient((request) async {
        if (request.url.path.endsWith("/logout")) {
          logoutArrived.complete();
          return http.Response("{}", 200);
        }
        return _verified("a", expiresAt: expiring);
      }),
    );
  });
}
