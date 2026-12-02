import "package:flutter_riverpod/flutter_riverpod.dart";
import "package:kiosk_app/features/intake/data/models/patient_model.dart";
import "package:kiosk_app/features/intake/data/sources/api_client.dart";

class IntakeState {
  final String selectedLanguage;
  final String systemType;
  final PatientModel? patient;
  final bool isPmjayActive;
  final bool identityUnavailable;
  final bool coverageSimulated;
  final List<Map<String, String>> chatMessages;
  final List<String> currentOptions;
  final bool redFlagTriggered;
  final String tokenNumber;

  IntakeState({
    this.selectedLanguage = "Hindi (हिन्दी)",
    this.systemType = "COMBINED",
    this.patient,
    this.isPmjayActive = false,
    this.identityUnavailable = false,
    this.coverageSimulated = false,
    this.chatMessages = const [],
    this.currentOptions = const ["Haan, bilkul", "Nahi", "Thoda bohot"],
    this.redFlagTriggered = false,
    this.tokenNumber = "",
  });

  IntakeState copyWith({
    String? selectedLanguage,
    String? systemType,
    PatientModel? patient,
    bool? isPmjayActive,
    bool? identityUnavailable,
    bool? coverageSimulated,
    bool clearPatient = false,
    List<Map<String, String>>? chatMessages,
    List<String>? currentOptions,
    bool? redFlagTriggered,
    String? tokenNumber,
  }) {
    return IntakeState(
      selectedLanguage: selectedLanguage ?? this.selectedLanguage,
      systemType: systemType ?? this.systemType,
      patient: clearPatient ? null : patient ?? this.patient,
      isPmjayActive: isPmjayActive ?? this.isPmjayActive,
      identityUnavailable: identityUnavailable ?? this.identityUnavailable,
      coverageSimulated: coverageSimulated ?? this.coverageSimulated,
      chatMessages: chatMessages ?? this.chatMessages,
      currentOptions: currentOptions ?? this.currentOptions,
      redFlagTriggered: redFlagTriggered ?? this.redFlagTriggered,
      tokenNumber: tokenNumber ?? this.tokenNumber,
    );
  }
}

class IntakeNotifier extends StateNotifier<IntakeState> {
  final ApiClient _api = ApiClient();

  IntakeNotifier() : super(IntakeState());

  void setLanguage(String lang) {
    state = state.copyWith(selectedLanguage: lang);
  }

  void setSystemType(String type) {
    state = state.copyWith(systemType: type);
  }

  Future<void> scanAbha() async {
    const sampleAbha = "91-4829-1029-4821";
    state = state.copyWith(
      clearPatient: true,
      identityUnavailable: false,
      coverageSimulated: false,
      isPmjayActive: false,
      tokenNumber: "",
    );
    final patientData = await _api.verifyAbha(sampleAbha);
    if (!mounted) return;
    if (patientData case {
      "patient_id": String patientId,
      "abha_number": sampleAbha,
      "abha_address": String abhaAddress,
      "name": String name,
      "gender": String gender,
      "age": int age,
      "phone": String phone,
      "address": String address,
    }) {
      final coverage = await _api.checkCoverage(patientId, sampleAbha);
      if (!mounted) return;
      final eligible = coverage?["eligible"];
      final amount = coverage?["coverage_amount_inr"];
      state = state.copyWith(
        patient: PatientModel(
          patientId: patientId,
          abhaNumber: sampleAbha,
          abhaAddress: abhaAddress,
          name: name,
          gender: gender,
          age: age,
          phone: phone,
          address: address,
          pmjayEligible: eligible == true,
          pmjayCoverageAmount: eligible == true && amount is num
              ? amount.toDouble()
              : 0,
        ),
        coverageSimulated: eligible is bool,
        isPmjayActive: eligible == true,
      );
    } else {
      state = state.copyWith(identityUnavailable: true);
    }
  }

  Future<void> sendPatientSpeech(String text) async {
    final updatedMessages = List<Map<String, String>>.from(state.chatMessages);
    updatedMessages.add({"role": "patient", "text": text});
    
    final response = await _api.sendChat(text, state.systemType);
    final reply = response["reply_text"] ?? "Samajh gaya.";
    final opts = List<String>.from(response["suggested_options"] ?? []);
    final isRed = response["red_flag"]?["is_triggered"] ?? false;

    updatedMessages.add({"role": "system", "text": reply});

    state = state.copyWith(
      chatMessages: updatedMessages,
      currentOptions: opts,
      redFlagTriggered: isRed,
    );
  }

  Future<void> finalizeIntake() async {
    final patient = state.patient;
    if (patient == null || state.tokenNumber.isNotEmpty) return;
    final complaint = state.chatMessages.isNotEmpty
        ? state.chatMessages.firstWhere((m) => m["role"] == "patient", orElse: () => {"text": "General consultation"})["text"] ?? "General consultation"
        : "General consultation";

    final token = await _api.registerPatientEncounter(
      patientId: patient.patientId,
      name: patient.name,
      phone: patient.phone,
      abhaNumber: patient.abhaNumber,
      chiefComplaint: complaint,
      isEmergency: state.redFlagTriggered,
      pmjayEligible: state.isPmjayActive,
    );
    if (mounted && state.patient == patient && token != null) {
      state = state.copyWith(tokenNumber: token);
    }
  }
}

final intakeProvider = StateNotifierProvider<IntakeNotifier, IntakeState>((ref) {
  return IntakeNotifier();
});
