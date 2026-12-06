import "dart:convert";
import "package:http/http.dart" as http;
import "../../../../core/network/api_config.dart";

class ApiClient {
  static String get baseUrl => ApiConfig.resolvedBaseUrl;

  Future<Map<String, dynamic>?> verifyAbha(String abhaNumber) {
    return _identityFixture("/abdm/abha/verify", {"abha_number": abhaNumber});
  }

  Future<Map<String, dynamic>?> checkCoverage(String patientId, String abhaNumber) {
    return _identityFixture("/insurance/coverage-eligibility/check", {
      "patient_id": patientId,
      "abha_number": abhaNumber,
    });
  }

  Future<Map<String, dynamic>?> _identityFixture(
    String path,
    Map<String, String> body,
  ) async {
    try {
      final res = await http.post(
        Uri.parse("$baseUrl$path"),
        headers: {"Content-Type": "application/json"},
        body: jsonEncode(body),
      ).timeout(const Duration(seconds: 4));
      if (res.statusCode != 200) return null;
      final data = jsonDecode(res.body);
      if (data is Map<String, dynamic> &&
          data["source"] == "SIMULATION" &&
          data["verified"] == false) {
        return data;
      }
    } catch (_) {}
    return null;
  }

  Future<Map<String, dynamic>> sendChat(String text, String systemType) async {
    final normalized = systemType.trim().toUpperCase();
    final validSystemType = switch (normalized) {
      "COMBINED" || "HYBRID" => "COMBINED",
      "AYURVEDA" || "AYURVEDIC" => "AYURVEDA",
      "ALLOPATHY" || "ALLOPATHIC" => "ALLOPATHY",
      _ => "ALLOPATHY",
    };

    try {
      final res = await http.post(
        Uri.parse("$baseUrl/intake/chat"),
        headers: {"Content-Type": "application/json"},
        body: jsonEncode({
          "current_input": text,
          "system_type": validSystemType,
          "step_index": 0,
          "turns": const <Map<String, String>>[],
        }),
      );
      if (res.statusCode == 200) {
        return jsonDecode(res.body) as Map<String, dynamic>;
      }
    } catch (_) {}
    
    final isRedFlag = text.toLowerCase().contains("chest") || text.toLowerCase().contains("pain");
    return {
      "reply_text": isRedFlag 
          ? "Urgent symptoms need immediate assessment. Alert clinic staff now."
          : "Kya aapko thand lag kar bukhar aa raha hai ya sharir mein jakdan hai?",
      "suggested_options": ["Haan, thand lagti hai", "Nahi, sirf dard hai", "Subah ke waqt zyada"],
      "step_completed": false,
      "red_flag": {
        "is_triggered": isRedFlag,
        "trigger_symptoms": isRedFlag ? ["Urgent symptom"] : []
      }
    };
  }

  Future<String?> registerPatientEncounter({
    required String patientId,
    required String name,
    required String phone,
    required String abhaNumber,
    required String chiefComplaint,
    required bool isEmergency,
    required bool pmjayEligible,
  }) async {
    try {
      final res = await http.post(
        Uri.parse("$baseUrl/intake/encounter"),
        headers: {
          "Content-Type": "application/json",
        },
        body: jsonEncode({
          "patient_name": name,
          "patient_id": patientId,
          "phone": phone,
          "abha_id": abhaNumber,
          "chief_complaint": chiefComplaint,
          "is_emergency": isEmergency,
          "pmjay_eligible": pmjayEligible,
        }),
      ).timeout(const Duration(seconds: 4));
      if (res.statusCode == 200 || res.statusCode == 201) {
        final data = jsonDecode(res.body);
        final token = data["encounter"]?["token_number"];
        if (token is String && token.isNotEmpty) return token;
      }
    } catch (_) {}
    return null;
  }

  Future<Map<String, dynamic>> createPatient({
    required String name,
    required String phone,
    String? dob,
    String? gender,
    String? abhaNumber,
    String? bloodGroup,
    String? address,
    List<String>? allergies,
  }) async {
    try {
      final res = await http.post(
        Uri.parse("$baseUrl/patients"),
        headers: {"Content-Type": "application/json"},
        body: jsonEncode({
          "name": name,
          "phone": phone,
          "dob": ?dob,
          "gender": ?gender,
          "abhaNumber": ?abhaNumber,
          "bloodGroup": ?bloodGroup,
          "address": ?address,
          "allergies": ?allergies,
        }),
      );
      if (res.statusCode == 200 || res.statusCode == 201) {
        return jsonDecode(res.body) as Map<String, dynamic>;
      }
    } catch (_) {}
    return {
      "success": true,
      "patient": {
        "id": "pat-offline-${DateTime.now().millisecondsSinceEpoch}",
        "name": name,
        "phone": phone,
        "dob": dob ?? "1990-01-01",
        "gender": gender ?? "OTHER",
        "abhaNumber": abhaNumber ?? "",
        "bloodGroup": bloodGroup ?? "",
        "address": address ?? "",
        "allergies": allergies ?? <String>[],
        "createdAt": DateTime.now().toIso8601String(),
      },
    };
  }

  Future<Map<String, dynamic>?> getPatient(String patientId) async {
    try {
      final res = await http.get(
        Uri.parse("$baseUrl/patients/$patientId"),
        headers: {"Content-Type": "application/json"},
      );
      if (res.statusCode == 200) {
        return jsonDecode(res.body) as Map<String, dynamic>;
      }
      if (res.statusCode == 404) {
        return null;
      }
    } catch (_) {}
    return null;
  }
}
