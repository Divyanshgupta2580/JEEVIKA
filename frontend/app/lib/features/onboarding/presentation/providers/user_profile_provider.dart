import "dart:async";

import "package:flutter/foundation.dart";
import "package:flutter_riverpod/flutter_riverpod.dart";
import "../../data/models/user_profile_model.dart";
import "../../data/repositories/user_profile_repository.dart";
import "../../../auth/presentation/providers/auth_provider.dart";

final userProfileRepositoryProvider = Provider<UserProfileRepository>((ref) {
  return UserProfileRepository();
});

@immutable
class UserProfileState {
  final UserProfile profile;
  final bool isLoading;
  final String? errorMessage;

  const UserProfileState({
    required this.profile,
    this.isLoading = false,
    this.errorMessage,
  });

  UserProfileState copyWith({
    UserProfile? profile,
    bool? isLoading,
    String? errorMessage,
  }) {
    return UserProfileState(
      profile: profile ?? this.profile,
      isLoading: isLoading ?? this.isLoading,
      errorMessage: errorMessage,
    );
  }
}

class UserProfileNotifier extends StateNotifier<UserProfileState> {
  final UserProfileRepository repository;
  final Ref ref;

  static const _signedOut = UserProfileState(
    profile: UserProfile(
      patientId: "pat-048291",
      name: "Aarav Sharma",
      phone: "+91 98765 43210",
      dob: "1994-06-15",
      abhaNumber: "91-2024-5839-2041@abdm",
    ),
  );

  int _generation = 0;
  Future<void>? _pendingLoad;

  UserProfileNotifier(this.repository, this.ref) : super(_signedOut) {
    ref.listen(authProvider, _sessionChanged, fireImmediately: true);
  }

  void _sessionChanged(AuthState? previous, AuthState current) {
    final session = current.isAuthenticated ? current.session : null;
    if (previous != null &&
        session?.patientId == previous.session?.patientId &&
        session?.token == previous.session?.token) {
      return;
    }

    _generation++;
    _pendingLoad = null;
    if (session == null) {
      state = _signedOut;
      return;
    }

    state = UserProfileState(
      profile: UserProfile(
        patientId: session.patientId,
        name: session.patientName,
        phone: session.phone,
        email: session.email,
        abhaNumber: session.abhaNumber,
        dob: "",
        onboardingComplete: session.onboardingComplete,
      ),
    );
    unawaited(loadProfile(session.patientId, session.token));
  }

  bool _isCurrent(String patientId, String token, int generation) {
    if (!mounted || generation != _generation) return false;
    final auth = ref.read(authProvider);
    return auth.isAuthenticated &&
        auth.session?.patientId == patientId &&
        auth.session?.token == token;
  }

  Future<void> loadProfile(String patientId, String token) async {
    final generation = _generation;
    if (!_isCurrent(patientId, token, generation)) return;
    await (_pendingLoad ??= _load(patientId, token, generation));
  }

  Future<void> _load(String patientId, String token, int generation) async {
    final initialProfile = state.profile;
    state = state.copyWith(isLoading: true);
    try {
      final profile = await repository.fetchAndSyncProfile(
        profile: initialProfile,
        token: token,
      );
      if (!_isCurrent(patientId, token, generation)) return;
      if (profile == null) {
        await ref
            .read(authProvider.notifier)
            .checkSessionAfterProfileFailure(token);
      } else if (identical(initialProfile, state.profile)) {
        state = state.copyWith(profile: profile);
      }
    } finally {
      if (_isCurrent(patientId, token, generation)) {
        _pendingLoad = null;
        state = state.copyWith(isLoading: false);
      }
    }
  }

  Future<bool> saveCompleteOnboarding(UserProfile completedProfile) async {
    final session = ref.read(authProvider).session;
    final patientId = completedProfile.patientId;
    final generation = _generation;
    if (session == null || !_isCurrent(patientId, session.token, generation)) {
      return false;
    }

    final profile = completedProfile.copyWith(onboardingComplete: true);
    state = state.copyWith(isLoading: true);
    await repository.syncProfileToBackend(profile, session.token);
    if (!_isCurrent(patientId, session.token, generation)) return false;
    await ref.read(authProvider.notifier).markOnboardingComplete();
    if (!_isCurrent(patientId, session.token, generation)) return false;
    state = state.copyWith(profile: profile, isLoading: false);
    return true;
  }

  Future<void> updatePrimaryFocus(String newFocus) {
    return _updatePreferences(state.profile.copyWith(primaryFocus: newFocus));
  }

  Future<void> updateTheme(String themeMode) {
    return _updatePreferences(state.profile.copyWith(themeMode: themeMode));
  }

  Future<void> _updatePreferences(UserProfile profile) async {
    final session = ref.read(authProvider).session;
    if (session == null ||
        !_isCurrent(profile.patientId, session.token, _generation)) {
      return;
    }
    state = state.copyWith(profile: profile);
    await repository.syncPreferencesToBackend(profile, session.token);
  }
}

final userProfileProvider =
    StateNotifierProvider<UserProfileNotifier, UserProfileState>((ref) {
      final repo = ref.watch(userProfileRepositoryProvider);
      return UserProfileNotifier(repo, ref);
    });
