import "package:flutter/material.dart";
import "package:flutter_riverpod/flutter_riverpod.dart";
import "package:flutter_test/flutter_test.dart";
import "package:kiosk_app/core/constants/app_strings.dart";
import "package:kiosk_app/core/localization/app_localizations.dart";
import "package:kiosk_app/features/auth/presentation/screens/login_screen.dart";
import "package:kiosk_app/features/auth/presentation/screens/signup_screen.dart";
import "package:kiosk_app/features/headquarters/presentation/screens/headquarters_screen.dart";
import "package:kiosk_app/features/her/presentation/screens/her_hub_screen.dart";
import "package:kiosk_app/features/intake/presentation/screens/language_screen.dart";
import "package:kiosk_app/features/portal/presentation/screens/portal_selection_screen.dart";
import "package:kiosk_app/features/prescription/presentation/screens/medicine_reminder_screen.dart";
import "package:shared_preferences/shared_preferences.dart";

Future<void> _pumpNarrowScreen(
  WidgetTester tester,
  Widget child, {
  required String initialLocale,
}) async {
  tester.view.physicalSize = const Size(360, 640);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
  });

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        appLocaleProvider.overrideWith(
          (ref) => AppLocaleNotifier()..setLocale(initialLocale),
        ),
      ],
      child: MaterialApp(home: child),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  test("translates UI keys for all 5 languages while preserving clinical values", () {
    expect(supportedAppLocales.map((item) => item.code).toList(), [
      "en",
      "hi",
      "pa",
      "ta",
      "te",
    ]);
    expect(normalizeAppLocaleCode("te-IN"), "te");
    expect(normalizeAppLocaleCode("pa_IN"), "pa");

    for (final code in ["hi", "pa", "ta", "te"]) {
      final l10n = AppLocalizations(code);
      expect(l10n.t("Sign In"), isNot("Sign In"));
      expect(l10n.t("Health Modules"), isNot("Health Modules"));
      expect(l10n.t(AppStrings.prescriptionHeader), isNot(AppStrings.prescriptionHeader));

      // Original clinical drug names and clinician names remain untouched.
      expect(l10n.t("Febuxostat 40mg"), "Febuxostat 40mg");
      expect(l10n.t("Dr. Ananya Sharma"), "Dr. Ananya Sharma");
      expect(l10n.t(AppStrings.prescriptionSubtitle), AppStrings.prescriptionSubtitle);
      expect(l10n.t("BAT-2026-F40"), "BAT-2026-F40");
    }
  });

  test("formats integer-paise currency, numbers, and dates cleanly across locales", () {
    final en = AppLocalizations("en");
    final te = AppLocalizations("te");
    expect(en.formatCurrencyPaise(88220000), "₹8,82,200.00");
    expect(en.formatCurrencyPaise(-12550), "-₹125.50");
    expect(te.formatCurrencyPaise(88220000), contains("₹"));
    expect(te.formatDate(DateTime(2026, 11, 30)), contains("2026"));
    expect(te.formatDate(DateTime(2026, 11, 30)), isNot(en.formatDate(DateTime(2026, 11, 30))));
  });

  test("persists Flutter locale preference without storing authentication credentials", () async {
    SharedPreferences.setMockInitialValues({});

    final firstContainer = ProviderContainer();
    await firstContainer.read(appLocaleProvider.notifier).ready;
    expect(firstContainer.read(appLocaleProvider), "en");

    await firstContainer.read(appLocaleProvider.notifier).setLocale("te-IN");
    expect(firstContainer.read(appLocaleProvider), "te");
    firstContainer.dispose();

    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getKeys(), [appLocaleStorageKey]);
    expect(prefs.getString(appLocaleStorageKey), "te");

    final secondContainer = ProviderContainer();
    await secondContainer.read(appLocaleProvider.notifier).ready;
    expect(secondContainer.read(appLocaleProvider), "te");
    secondContainer.dispose();
  });

  for (final locale in ["hi", "pa", "ta", "te"]) {
    testWidgets("renders narrow 360px screens in '$locale' with zero overflow", (tester) async {
      SharedPreferences.setMockInitialValues({appLocaleStorageKey: locale});

      await _pumpNarrowScreen(tester, const PortalSelectionScreen(), initialLocale: locale);
      expect(find.text(AppLocalizations(locale).t("Health Modules")), findsOneWidget);

      await _pumpNarrowScreen(tester, const LoginScreen(), initialLocale: locale);
      expect(find.text(AppLocalizations(locale).t("Mobile Phone")), findsOneWidget);
      expect(find.text("Ramesh Chandra · pat-048291"), findsOneWidget);

      await _pumpNarrowScreen(tester, const SignupScreen(), initialLocale: locale);
      expect(find.text(AppLocalizations(locale).t("Create Patient Profile")), findsOneWidget);

      await _pumpNarrowScreen(tester, const HeadquartersScreen(), initialLocale: locale);
      expect(find.text(AppLocalizations(locale).t("Multi-Clinic Network Overview")), findsOneWidget);

      await _pumpNarrowScreen(tester, const MedicineReminderScreen(), initialLocale: locale);
      expect(find.text(AppLocalizations(locale).t(AppStrings.prescriptionHeader)), findsOneWidget);
      expect(find.text(AppStrings.prescriptionSubtitle), findsOneWidget);

      await _pumpNarrowScreen(tester, const HerHubScreen(), initialLocale: locale);
      expect(find.text(AppLocalizations(locale).t("Log how you feel")), findsOneWidget);

      await _pumpNarrowScreen(tester, const LanguageScreen(), initialLocale: locale);
    });
  }

  testWidgets("AppLanguageButton switches language interactively and preserves clinical records", (tester) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });

    await tester.pumpWidget(
      const ProviderScope(
        child: MaterialApp(home: LoginScreen()),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text("Mobile Phone"), findsOneWidget);
    expect(find.text("Ramesh Chandra · pat-048291"), findsOneWidget);

    await tester.tap(find.text("EN"));
    await tester.pumpAndSettle();
    await tester.tap(find.text("తెలుగు"));
    await tester.pumpAndSettle();

    expect(find.text("మొబైల్ ఫోన్"), findsOneWidget);
    expect(find.text("Ramesh Chandra · pat-048291"), findsOneWidget);

    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(appLocaleStorageKey), "te");
  });
}
