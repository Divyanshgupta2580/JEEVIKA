import "package:flutter/material.dart";
import "package:flutter_test/flutter_test.dart";
import "package:flutter_riverpod/flutter_riverpod.dart";
import "package:kiosk_app/main.dart";
import "package:kiosk_app/core/router/app_router.dart";
import "package:kiosk_app/core/constants/app_strings.dart";
import "package:kiosk_app/features/portal/presentation/screens/portal_selection_screen.dart";
import "package:kiosk_app/features/doctor/presentation/screens/doctor_consultation_screen.dart";
import "package:kiosk_app/features/nurse/presentation/screens/nurse_triage_screen.dart";
import "package:kiosk_app/features/headquarters/presentation/screens/headquarters_screen.dart";
import "package:kiosk_app/features/clinical_mgmt/presentation/screens/clinical_management_screen.dart";
import "package:kiosk_app/features/yoga/presentation/screens/yoga_prescription_screen.dart";
import "package:kiosk_app/features/longevity/presentation/screens/longevity_screen.dart";
import "package:kiosk_app/features/womens_health/presentation/screens/womens_health_screen.dart";
import "package:kiosk_app/features/intake/presentation/providers/intake_provider.dart";
import "package:kiosk_app/features/intake/presentation/screens/identify_screen.dart";
import "package:kiosk_app/features/intake/presentation/screens/language_screen.dart";
import "package:kiosk_app/features/intake/presentation/screens/scan_screen.dart";
import "package:kiosk_app/features/intake/presentation/screens/summarize_screen.dart";
import "package:kiosk_app/features/intake/presentation/screens/queue_token_screen.dart";
import "package:kiosk_app/features/her/presentation/screens/her_hub_screen.dart";
import "package:kiosk_app/features/her/presentation/screens/her_cycle_screen.dart";
import "package:kiosk_app/features/her/presentation/screens/her_doctor_summary_screen.dart";
import "package:kiosk_app/features/her/presentation/screens/her_wearable_screen.dart";
import "package:kiosk_app/features/her/presentation/screens/her_wellness_studio_screen.dart";
import "package:kiosk_app/features/her/presentation/screens/her_questionnaire_screen.dart";
import "package:kiosk_app/features/her/presentation/screens/her_symptom_journal_screen.dart";
import "package:kiosk_app/features/prescription/presentation/screens/medicine_reminder_screen.dart";
import "package:kiosk_app/features/auth/presentation/screens/login_screen.dart";
import "package:kiosk_app/features/auth/presentation/screens/signup_screen.dart";
import "package:kiosk_app/features/onboarding/presentation/screens/onboarding_wizard_screen.dart";
import "package:shared_preferences/shared_preferences.dart";

class _IssuedIntakeNotifier extends IntakeNotifier {
  _IssuedIntakeNotifier() {
    state = state.copyWith(tokenNumber: "#042");
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  testWidgets("Private mobile routes require a verified session", (tester) async {
    final container = ProviderContainer();
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(container: container, child: const JeevikaApp()),
    );
    await tester.pumpAndSettle();
    expect(find.byType(LoginScreen), findsOneWidget);
    expect(find.byType(PortalSelectionScreen), findsNothing);

    final router = container.read(appRouterProvider);
    router.go("/her/cycle-calendar");
    await tester.pumpAndSettle();
    expect(find.byType(LoginScreen), findsOneWidget);
    expect(find.byType(HerCycleScreen), findsNothing);
    final uri = router.routeInformationProvider.value.uri;
    expect(uri.path, "/login");
    expect(afterPatientLogin(uri, onboardingComplete: true), "/her/cycle-calendar");

    router.go("/doctor");
    await tester.pumpAndSettle();
    expect(find.byType(LoginScreen), findsOneWidget);
    expect(find.byType(DoctorConsultationScreen), findsNothing);

    router.go("/scan");
    await tester.pumpAndSettle();
    expect(find.byType(ScanScreen), findsNothing);
    router.go("/summarize");
    await tester.pumpAndSettle();
    expect(find.byType(SummarizeScreen), findsNothing);
  });

  group("Mobile 360x640 Viewport Zero-Overflow Tests", () {
    Future<void> testScreen(WidgetTester tester, Widget screen) async {
      tester.view.physicalSize = const Size(360, 640);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        ProviderScope(
          child: MaterialApp(
            home: screen,
          ),
        ),
      );
      await tester.pumpAndSettle();
    }

    testWidgets("PortalSelectionScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const PortalSelectionScreen());
      expect(find.text(AppStrings.appName), findsOneWidget);
    });

    testWidgets("DoctorConsultationScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const DoctorConsultationScreen());
      expect(find.text(AppStrings.doctorPortal), findsOneWidget);
    });

    testWidgets("NurseTriageScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const NurseTriageScreen());
      expect(find.text(AppStrings.nursePortal), findsOneWidget);
    });

    testWidgets("HeadquartersScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const HeadquartersScreen());
      expect(find.text(AppStrings.hqCommand), findsOneWidget);
    });

    testWidgets("ClinicalManagementScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const ClinicalManagementScreen());
      expect(find.text(AppStrings.clinicalManagement), findsOneWidget);
    });

    testWidgets("ClinicalManagementScreen renders HQ connection badge and satellite clinic name", (tester) async {
      await testScreen(
        tester,
        const ClinicalManagementScreen(
          clinicId: "clinic-north-opd",
          clinicName: "Jeevika North Satellite Clinic (OPD)",
          status: "NORMAL",
          occupancy: "72%",
        ),
      );
      expect(find.text("Jeevika North Satellite Clinic (OPD)"), findsWidgets);
      expect(find.text("Linked to Jeevika Central Hospital Network (HQ)"), findsOneWidget);
      expect(find.text("NORMAL"), findsOneWidget);
    });

    testWidgets("YogaPrescriptionScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const YogaPrescriptionScreen());
      expect(find.text(AppStrings.yogaHeader), findsOneWidget);
    });

    testWidgets("LongevityScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const LongevityScreen());
      expect(find.text(AppStrings.vitalisHeader), findsOneWidget);
    });

    testWidgets("WomensHealthScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const WomensHealthScreen());
      expect(find.text(AppStrings.womensHealthHeader), findsOneWidget);
    });

    testWidgets("LanguageScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const LanguageScreen());
      expect(find.text("Select your preferred language to begin sample intake"), findsOneWidget);
    });

    testWidgets("IdentifyScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const IdentifyScreen());
      expect(find.text("Step 1: Patient Identification"), findsOneWidget);
    });

    testWidgets("ScanScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const ScanScreen());
      expect(find.text("Step 3: Document Digitization"), findsOneWidget);
      expect(find.text("Document scanning unavailable"), findsOneWidget);
      expect(find.text("No document was captured or extracted."), findsOneWidget);
      final captureButton = tester.widget<ElevatedButton>(
        find.byWidgetPredicate((widget) => widget is ElevatedButton),
      );
      expect(captureButton.onPressed, isNull);
      expect(find.textContaining("Confidence"), findsNothing);
      expect(find.textContaining("Generate SOAP Summary"), findsNothing);
    });

    testWidgets("SummarizeScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const SummarizeScreen());
      expect(find.text("Step 4: Structured SOAP Note"), findsOneWidget);
    });

    testWidgets("QueueTokenScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(
        tester,
        ProviderScope(
          overrides: [intakeProvider.overrideWith((ref) => _IssuedIntakeNotifier())],
          child: const QueueTokenScreen(),
        ),
      );
      expect(find.text("Intake Complete & Token Issued"), findsOneWidget);
      expect(find.text("#042"), findsOneWidget);
    });

    testWidgets("QueueTokenScreen distinguishes an unavailable token", (tester) async {
      await testScreen(tester, const QueueTokenScreen());
      expect(find.text("Queue Token Unavailable"), findsOneWidget);
      expect(find.text("PM-JAY unavailable"), findsOneWidget);
      expect(find.text("Intake Complete & Token Issued"), findsNothing);
      expect(find.text("#042"), findsNothing);
    });

    testWidgets("HerHubScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const HerHubScreen());
      expect(find.text("Jeevika HER"), findsOneWidget);
    });

    testWidgets("HerCycleScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const HerCycleScreen());
      expect(find.text("Cycle & Menstrual History"), findsOneWidget);
    });

    testWidgets("HerDoctorSummaryScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const HerDoctorSummaryScreen());
      expect(find.text("Doctor-Ready Clinical Summary"), findsOneWidget);
    });

    testWidgets("HerWearableScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const HerWearableScreen());
      expect(find.text("Wearables & Telemetry"), findsOneWidget);
    });

    testWidgets("HerWellnessStudioScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const HerWellnessStudioScreen());
      expect(find.text("Wellness & Yoga Studio"), findsOneWidget);
    });

    testWidgets("HerQuestionnaireScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const HerQuestionnaireScreen());
      expect(find.text("Adaptive Questionnaire"), findsOneWidget);
    });

    testWidgets("HerSymptomJournalScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const HerSymptomJournalScreen());
      expect(find.text("Daily Symptom Journal"), findsOneWidget);
    });

    testWidgets("MedicineReminderScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const MedicineReminderScreen());
      expect(find.text(AppStrings.prescriptionHeader), findsOneWidget);
      expect(find.text("Dr. Ananya Sharma"), findsOneWidget);
      expect(find.text("Febuxostat 40mg"), findsOneWidget);
    });

    testWidgets("LoginScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const LoginScreen());
      expect(find.text("Integrated Ayush & Modern Care · Patient Portal"), findsOneWidget);
      expect(find.text("Instant Demo Patient"), findsOneWidget);
      expect(find.text("Launch"), findsNothing);
    });

    testWidgets("SignupScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const SignupScreen());
      expect(find.text("Join Jeevika Healthcare"), findsOneWidget);
      expect(find.text("Create Patient Profile"), findsOneWidget);
    });

    testWidgets("OnboardingWizardScreen renders on 360px width with no overflow", (tester) async {
      await testScreen(tester, const OnboardingWizardScreen());
      expect(find.text("Personalized Care Setup"), findsOneWidget);
      expect(find.text("Step 1 of 4"), findsOneWidget);
      expect(find.text("Next Step →"), findsOneWidget);
    });
  });
}
