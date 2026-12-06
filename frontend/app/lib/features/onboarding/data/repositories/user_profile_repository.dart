import "package:flutter/foundation.dart";
import "../../../../core/network/data_socket.dart";
import "../models/user_profile_model.dart";

class UserProfileRepository {
  Future<UserProfile?> fetchAndSyncProfile({
    required UserProfile profile,
    required String token,
  }) async {
    final socket = DataSocket.instance;
    final path = "/patient/${profile.patientId}";
    try {
      final responses = await Future.wait([
        socket.request(token, "GET", "$path/profile"),
        socket.request(token, "GET", "$path/preferences"),
        socket.request(token, "GET", "$path/ayurveda"),
      ]);
      final patient = _object(responses[0], "patient");
      if (patient["id"] != profile.patientId) return profile;
      final preferences = _object(responses[1], "preferences");
      final ayurveda = _object(responses[2], "ayurveda");

      return profile.copyWith(
        name: patient["name"] as String?,
        phone: patient["phone"] as String?,
        dob: patient["dob"] as String?,
        sex: (patient["sex"] as String?)?.toUpperCase(),
        bloodGroup: patient["bloodGroup"] as String?,
        abhaNumber: patient["abhaNumber"] as String?,
        address: patient["address"] as String?,
        emergencyContact: patient["emergencyContact"] as String?,
        allergies: (patient["allergies"] as List?)
            ?.whereType<String>()
            .toList(),
        chronicConditions: (patient["chronicConditions"] as List?)
            ?.whereType<String>()
            .toList(),
        primaryFocus: preferences["primaryFocus"] as String?,
        themeMode: preferences["themeMode"] as String?,
        language:
            (preferences["language"] ?? patient["preferredLang"]) as String?,
        primaryDosha: ayurveda["primaryDosha"] as String?,
        secondaryDosha: ayurveda["secondaryDosha"] as String?,
        prakritiSummary: ayurveda["prakritiSummary"] as String?,
        agniType: ayurveda["agniType"] as String?,
      );
    } catch (_) {
      debugPrint("Patient profile could not be refreshed.");
      return null;
    }
  }

  Map<String, Object?> _object(Object? response, String key) {
    if (response is Map<String, Object?>) {
      final value = response[key];
      if (value is Map<String, Object?>) return value;
    }
    return const {};
  }

  Future<void> syncProfileToBackend(UserProfile profile, String token) async {
    try {
      final socket = DataSocket.instance;
      final path = "/patient/${profile.patientId}";

      // Sync Profile
      final profilePayload = <String, dynamic>{
        "name": profile.name,
        if (profile.dob.isNotEmpty) "dob": profile.dob,
        "sex": profile.sex,
        "allergies": profile.allergies,
        "chronicConditions": profile.chronicConditions,
        "preferredLang": profile.language,
      };
      if (profile.bloodGroup != null && profile.bloodGroup!.isNotEmpty) {
        profilePayload["bloodGroup"] = profile.bloodGroup;
      }
      if (profile.address != null && profile.address!.isNotEmpty) {
        profilePayload["address"] = profile.address;
      }
      if (profile.emergencyContact != null &&
          profile.emergencyContact!.isNotEmpty) {
        profilePayload["emergencyContact"] = profile.emergencyContact;
      }

      await socket.request(token, "PUT", "$path/profile", body: profilePayload);

      await _writePreferences(profile, token);

      await socket.request(
        token,
        "PUT",
        "$path/ayurveda",
        body: {
          "primaryDosha": profile.primaryDosha,
          "secondaryDosha": profile.secondaryDosha,
          "prakritiSummary": profile.prakritiSummary,
          "agniType": profile.agniType,
        },
      );
    } catch (_) {
      debugPrint("Patient profile could not be synchronized.");
    }
  }

  Future<void> syncPreferencesToBackend(
    UserProfile profile,
    String token,
  ) async {
    try {
      await _writePreferences(profile, token);
    } catch (_) {
      debugPrint("Patient preferences could not be synchronized.");
    }
  }

  Future<Object?> _writePreferences(UserProfile profile, String token) {
    return DataSocket.instance.request(
      token,
      "PUT",
      "/patient/${profile.patientId}/preferences",
      body: {
        "primaryFocus": profile.primaryFocus,
        "themeMode": profile.themeMode,
        "language": profile.language,
      },
    );
  }
}
