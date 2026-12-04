import "package:flutter/material.dart";
import "package:flutter_riverpod/flutter_riverpod.dart";
import "package:go_router/go_router.dart";
import "package:kiosk_app/core/constants/app_colors.dart";
import "package:kiosk_app/core/localization/app_localizations.dart";
import "package:kiosk_app/core/widgets/app_scaffold_shell.dart";
import "package:kiosk_app/features/intake/presentation/providers/intake_provider.dart";

class QueueTokenScreen extends ConsumerStatefulWidget {
  const QueueTokenScreen({super.key});

  @override
  ConsumerState<QueueTokenScreen> createState() => _QueueTokenScreenState();
}

class _QueueTokenScreenState extends ConsumerState<QueueTokenScreen> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) ref.read(intakeProvider.notifier).finalizeIntake();
    });
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(intakeProvider);
    final l10n = ref.watch(appLocalizationsProvider);
    final hasToken = state.tokenNumber.isNotEmpty;

    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: Container(
              constraints: const BoxConstraints(maxWidth: 550),
              child: Card(
                child: Padding(
                  padding: const EdgeInsets.all(24.0),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Padding(
                        padding: EdgeInsets.only(bottom: 20),
                        child: JeevikaLogoBadge(
                          height: 32,
                          borderRadius: 12,
                          padding: EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                        ),
                      ),
                      Icon(
                        hasToken ? Icons.check_circle : Icons.info_outline,
                        color: hasToken ? AppColors.success : AppColors.textMuted,
                        size: 64,
                      ),
                      const SizedBox(height: 16),
                      Text(
                        hasToken ? l10n.t("Intake Complete & Token Issued") : l10n.t("Queue Token Unavailable"),
                        style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
                        textAlign: TextAlign.center,
                      ),
                      const SizedBox(height: 8),
                      const Text(
                        "JEEVIKA Kiosk",
                        style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
                        textAlign: TextAlign.center,
                      ),
                      const Divider(height: 32),
                      Text(
                        l10n.t("YOUR OPD TOKEN NUMBER"),
                        style: const TextStyle(color: AppColors.textMuted, fontSize: 12, letterSpacing: 1.5),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        hasToken ? state.tokenNumber : "—",
                        style: const TextStyle(fontSize: 52, fontWeight: FontWeight.bold, color: AppColors.primaryLight),
                      ),
                      const SizedBox(height: 12),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                        decoration: BoxDecoration(color: AppColors.pmjayGold.withValues(alpha: 0.2), borderRadius: BorderRadius.circular(20)),
                        child: Text(
                          state.coverageSimulated ? "PM-JAY simulation" : "PM-JAY unavailable",
                          style: const TextStyle(color: AppColors.pmjayGold, fontWeight: FontWeight.bold, fontSize: 12),
                          textAlign: TextAlign.center,
                        ),
                      ),
                      const SizedBox(height: 20),
                      Text(
                        state.redFlagTriggered
                            ? "Urgent symptoms need immediate assessment. Alert clinic staff now."
                            : hasToken ? "This token belongs to the sample intake." : "Ask clinic staff for a queue token.",
                        textAlign: TextAlign.center,
                        style: const TextStyle(color: Colors.white70, fontSize: 13),
                      ),
                      const SizedBox(height: 24),
                      ElevatedButton.icon(
                        style: ElevatedButton.styleFrom(minimumSize: const Size.fromHeight(48)),
                        onPressed: () => context.go("/"),
                        icon: const Icon(Icons.refresh),
                        label: Text(l10n.t("Start Next Patient Intake")),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
