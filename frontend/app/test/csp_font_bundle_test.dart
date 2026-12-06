import "package:flutter/services.dart";
import "package:flutter_test/flutter_test.dart";
import "package:google_fonts/google_fonts.dart";
import "package:kiosk_app/core/network/api_config.dart";
import "package:kiosk_app/main.dart" as app_entry;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test("ApiConfig resolves same-origin API URL on web when unpinned", () {
    expect(
      ApiConfig.resolveFor(
        isWeb: true,
        pageUri: Uri.parse("https://127.0.0.1:19307/#/login"),
      ),
      "https://127.0.0.1:19307/api/v1",
    );
    expect(
      ApiConfig.resolveFor(
        isWeb: false,
        pageUri: Uri.parse("https://127.0.0.1:19307/#/login"),
      ),
      ApiConfig.baseUrl,
    );
  });

  test("bundles local PlusJakartaSans and Roboto fonts without runtime CDN fetching", () async {
    GoogleFonts.config.allowRuntimeFetching = true;
    app_entry.configureAppFonts();
    expect(GoogleFonts.config.allowRuntimeFetching, isFalse);

    final manifest = await AssetManifest.loadFromAssetBundle(rootBundle);
    final assets = manifest.listAssets();
    for (final file in const [
      "assets/google_fonts/PlusJakartaSans-Regular.ttf",
      "assets/google_fonts/PlusJakartaSans-Medium.ttf",
      "assets/google_fonts/PlusJakartaSans-SemiBold.ttf",
      "assets/google_fonts/PlusJakartaSans-Bold.ttf",
      "assets/fonts/Roboto-Regular.ttf",
      "assets/fonts/Roboto-Medium.ttf",
      "assets/fonts/Roboto-Bold.ttf",
    ]) {
      expect(assets, contains(file));
    }
  });
}
