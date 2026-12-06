import "dart:async";

import "../../../../core/network/data_socket.dart";
import "package:flutter/foundation.dart";
import "package:flutter_riverpod/flutter_riverpod.dart";
import "../../data/models/auth_models.dart";
import "../../data/repositories/auth_repository.dart";

final authRepositoryProvider = Provider<AuthRepository>((ref) {
  return AuthRepository();
});

@immutable
class AuthState {
  final bool isLoading;
  final AuthSession? session;
  final String? errorMessage;

  const AuthState({this.isLoading = false, this.session, this.errorMessage});

  bool get isAuthenticated {
    final current = session;
    return current != null &&
        current.token.isNotEmpty &&
        (current.expiresAt == null ||
            current.expiresAt!.isAfter(DateTime.now()));
  }

  AuthState copyWith({
    bool? isLoading,
    AuthSession? session,
    String? errorMessage,
  }) {
    return AuthState(
      isLoading: isLoading ?? this.isLoading,
      session: session ?? this.session,
      errorMessage: errorMessage,
    );
  }
}

class AuthNotifier extends StateNotifier<AuthState> {
  final AuthRepository repository;
  Timer? _expiry;
  int _operation = 0;

  late final Future<void> ready = _restore();

  AuthNotifier(this.repository) : super(const AuthState(isLoading: true)) {
    unawaited(ready);
  }

  Future<void> _restore() async {
    final operation = _operation;
    final restored = await repository.restoreSession();
    if (mounted && operation == _operation) _setSession(restored);
  }

  void _setSession(AuthSession? session, {bool isLoading = false}) {
    DataSocket.instance.setSession(
      session?.token,
      onUnauthorized: () {
        if (mounted && state.session?.token == session?.token) {
          unawaited(logout());
        }
      },
    );
    _expiry?.cancel();
    state = AuthState(session: session, isLoading: isLoading);
    final expiry = session?.expiresAt;
    if (expiry != null) _scheduleExpiry(expiry);
  }

  void _scheduleExpiry(DateTime expiry) {
    final remaining = expiry.difference(DateTime.now());
    if (remaining <= Duration.zero) {
      unawaited(logout());
      return;
    }
    // Browser timers cannot represent a full 30-day patient session.
    const maxDelay = Duration(days: 1);
    _expiry = Timer(
      remaining > maxDelay ? maxDelay : remaining,
      () => _scheduleExpiry(expiry),
    );
  }

  Future<bool> login(String identifier, String password) async {
    final operation = ++_operation;
    _setSession(null, isLoading: true);
    try {
      final session = await repository.login(
        identifier: identifier,
        password: password,
      );
      if (!mounted || operation != _operation) return false;
      _setSession(session);
      return true;
    } catch (e) {
      if (!mounted || operation != _operation) return false;
      state = AuthState(
        isLoading: false,
        errorMessage: e.toString().replaceFirst("Exception: ", ""),
      );
      return false;
    }
  }

  Future<bool> signup({
    required String name,
    required String phone,
    required String password,
    required String dob,
    required String sex,
    String? email,
    String? abhaNumber,
    String preferredLang = "hi",
  }) async {
    final operation = ++_operation;
    _setSession(null, isLoading: true);
    try {
      final session = await repository.signup(
        name: name,
        phone: phone,
        password: password,
        dob: dob,
        sex: sex,
        email: email,
        abhaNumber: abhaNumber,
        preferredLang: preferredLang,
      );
      if (!mounted || operation != _operation) return false;
      _setSession(session);
      return true;
    } catch (e) {
      if (!mounted || operation != _operation) return false;
      state = AuthState(
        isLoading: false,
        errorMessage: e.toString().replaceFirst("Exception: ", ""),
      );
      return false;
    }
  }

  Future<void> markOnboardingComplete() async {
    final session = state.session;
    if (session != null && state.isAuthenticated) {
      final operation = _operation;
      final updated = session.copyWith(onboardingComplete: true);
      await repository.saveSession(updated);
      if (mounted && operation == _operation) {
        state = state.copyWith(session: updated);
      }
    }
  }

  Future<void> checkSessionAfterProfileFailure(String token) async {
    final operation = _operation;
    if (state.session?.token != token) return;
    if (await repository.isSessionRejected(token) &&
        mounted &&
        operation == _operation) {
      await logout();
    }
  }

  Future<void> logout() async {
    _operation++;
    final token = state.session?.token;
    _setSession(null);
    if (token == null) {
      await repository.clearSession();
    } else {
      await repository.logout(token);
    }
  }

  @override
  void dispose() {
    _expiry?.cancel();
    DataSocket.instance.setSession(null);
    super.dispose();
  }
}

final authProvider = StateNotifierProvider<AuthNotifier, AuthState>((ref) {
  final repo = ref.watch(authRepositoryProvider);
  return AuthNotifier(repo);
});
