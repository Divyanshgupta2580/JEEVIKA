import "dart:convert";

import "package:flutter_test/flutter_test.dart";
import "package:http/http.dart" as http;
import "package:http/testing.dart";
import "package:kiosk_app/features/intake/presentation/providers/intake_provider.dart";

void main() {
  test(
    "ABHA outage leaves identity, coverage and queue token unavailable",
    () async {
      final intake = IntakeNotifier();
      addTearDown(intake.dispose);
      final calls = <String>[];
      await http.runWithClient(
        () async {
          await intake.scanAbha();
          await intake.finalizeIntake();
        },
        () => MockClient((request) async {
          calls.add(request.url.path);
          return http.Response("{}", 503);
        }),
      );

      expect(calls, [endsWith("/abdm/abha/verify")]);
      expect(intake.state.identityUnavailable, true);
      expect(intake.state.patient, isNull);
      expect(intake.state.coverageSimulated, false);
      expect(intake.state.isPmjayActive, false);
      expect(intake.state.tokenNumber, isEmpty);
    },
  );

  test(
    "explicit identity fixture does not imply coverage or a queue token",
    () async {
      final intake = IntakeNotifier();
      addTearDown(intake.dispose);
      final calls = <String, Object?>{};
      final sample = {
        "source": "SIMULATION",
        "verified": false,
        "patient_id": "sample-patient",
        "abha_number": "91-4829-1029-4821",
        "abha_address": "sample@abdm",
        "name": "Sample Patient",
        "gender": "OTHER",
        "age": 42,
        "phone": "sample",
        "address": "Sample Lane",
      };
      await http.runWithClient(
        () async {
          await intake.scanAbha();
          await intake.finalizeIntake();
        },
        () => MockClient((request) async {
          calls[request.url.path] = jsonDecode(request.body);
          if (request.url.path.endsWith("/abdm/abha/verify")) {
            return http.Response(jsonEncode(sample), 200);
          }
          if (request.url.path.endsWith(
            "/insurance/coverage-eligibility/check",
          )) {
            return http.Response('{"eligible":true}', 200);
          }
          return http.Response("{}", 410);
        }),
      );

      expect(calls.keys, [
        endsWith("/abdm/abha/verify"),
        endsWith("/insurance/coverage-eligibility/check"),
        endsWith("/intake/encounter"),
      ]);
      expect(
        calls.values.elementAt(1),
        containsPair("patient_id", "sample-patient"),
      );
      expect(calls.values.last, containsPair("pmjay_eligible", false));
      expect(intake.state.patient?.patientId, "sample-patient");
      expect(intake.state.coverageSimulated, false);
      expect(intake.state.isPmjayActive, false);
      expect(intake.state.tokenNumber, isEmpty);
    },
  );
}
