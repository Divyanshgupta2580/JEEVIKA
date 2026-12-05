import "package:flutter/material.dart";
import "package:flutter_riverpod/flutter_riverpod.dart";
import "package:intl/intl.dart";
import "package:shared_preferences/shared_preferences.dart";

/// Credential-free preference key for the Flutter app interface locale.
const String appLocaleStorageKey = "jeevika.app.locale";

class AppLocaleOption {
  final String code;
  final String nativeLabel;
  final String shortCode;
  final String intlLocale;

  const AppLocaleOption({
    required this.code,
    required this.nativeLabel,
    required this.shortCode,
    required this.intlLocale,
  });
}

const List<AppLocaleOption> supportedAppLocales = [
  AppLocaleOption(code: "en", nativeLabel: "English", shortCode: "EN", intlLocale: "en_IN"),
  AppLocaleOption(code: "hi", nativeLabel: "हिन्दी", shortCode: "हि", intlLocale: "hi_IN"),
  AppLocaleOption(code: "pa", nativeLabel: "ਪੰਜਾਬੀ", shortCode: "ਪੰ", intlLocale: "pa_IN"),
  AppLocaleOption(code: "ta", nativeLabel: "தமிழ்", shortCode: "த", intlLocale: "ta_IN"),
  AppLocaleOption(code: "te", nativeLabel: "తెలుగు", shortCode: "తె", intlLocale: "te_IN"),
];

String normalizeAppLocaleCode(String? raw) {
  if (raw == null || raw.trim().isEmpty) return "en";
  final base = raw.trim().toLowerCase().split(RegExp(r"[-_]")).first;
  for (final option in supportedAppLocales) {
    if (option.code == base) return option.code;
  }
  return "en";
}

class AppLocaleNotifier extends StateNotifier<String> {
  late final Future<void> _initialLoad;

  AppLocaleNotifier() : super("en") {
    _initialLoad = _loadSavedLocale();
  }

  Future<void> get ready => _initialLoad;

  Future<void> _loadSavedLocale() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getString(appLocaleStorageKey);
      if (saved != null && mounted) {
        state = normalizeAppLocaleCode(saved);
      }
    } catch (_) {
      // Keep default English locale when SharedPreferences is unavailable.
    }
  }

  /// Updates the active UI language without issuing network calls or storing credentials.
  Future<void> setLocale(String rawCode) async {
    final normalized = normalizeAppLocaleCode(rawCode);
    state = normalized;
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(appLocaleStorageKey, normalized);
    } catch (_) {
      // Preference remains active in memory for the current session.
    }
  }
}

final appLocaleProvider = StateNotifierProvider<AppLocaleNotifier, String>(
  (ref) => AppLocaleNotifier(),
);

final appLocalizationsProvider = Provider<AppLocalizations>(
  (ref) => AppLocalizations(ref.watch(appLocaleProvider)),
);

/// Static UI translations across JEEVIKA's 5 target languages.
/// Unreviewed static UI dictionary entries — native-speaker and clinician review recommended before clinical use.
class AppLocalizations {
  final String localeCode;

  const AppLocalizations(this.localeCode);

  AppLocaleOption get currentOption {
    final code = normalizeAppLocaleCode(localeCode);
    return supportedAppLocales.firstWhere(
      (item) => item.code == code,
      orElse: () => supportedAppLocales.first,
    );
  }

  String t(String english) {
    final code = normalizeAppLocaleCode(localeCode);
    if (code == "en") return english;
    return _translations[english]?[code] ?? english;
  }

  String formatNumber(num value) {
    try {
      return NumberFormat.decimalPattern(currentOption.intlLocale).format(value);
    } catch (_) {
      return NumberFormat.decimalPattern("en_IN").format(value);
    }
  }

  /// Integer-paise currency formatter without floating-point math.
  String formatCurrencyPaise(int paise) {
    final absPaise = paise.abs();
    final rupees = absPaise ~/ 100;
    final remPaise = absPaise % 100;
    final formattedRupees = formatNumber(rupees);
    final sign = paise < 0 ? "-" : "";
    return "$sign₹$formattedRupees.${remPaise.toString().padLeft(2, '0')}";
  }

  String formatDate(DateTime date) {
    final months = _shortMonths[normalizeAppLocaleCode(localeCode)] ?? _shortMonths["en"]!;
    final month = months[(date.month - 1).clamp(0, 11)];
    return "${date.day.toString().padLeft(2, '0')} $month ${date.year}";
  }
}

const Map<String, List<String>> _shortMonths = {
  "en": ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  "hi": ["जन", "फ़र", "मार्च", "अप्रै", "मई", "जून", "जुल", "अग", "सित", "अक्टू", "नव", "दिस"],
  "pa": ["ਜਨ", "ਫ਼ਰ", "ਮਾਰ", "ਅਪ੍ਰੈ", "ਮਈ", "ਜੂਨ", "ਜੁਲ", "ਅਗ", "ਸਤੰ", "ਅਕਤੂ", "ਨਵੰ", "ਦਸੰ"],
  "ta": ["ஜன", "பிப்", "மார்", "ஏப்", "மே", "ஜூன்", "ஜூலை", "ஆக", "செப்", "அக்", "நவ", "டிச"],
  "te": ["జన", "ఫిబ్ర", "మార్చి", "ఏప్రి", "మే", "జూన్", "జులై", "ఆగ", "సెప్టెం", "అక్టో", "నవం", "డిసెం"],
};

const Map<String, Map<String, String>> _translations = {
  // Navigation, Shell & Accessibility
  "Select language": {
    "hi": "भाषा चुनें",
    "pa": "ਭਾਸ਼ਾ ਚੁਣੋ",
    "ta": "மொழியைத் தேர்ந்தெடுக்கவும்",
    "te": "భాషను ఎంచుకోండి",
  },
  "Back": {
    "hi": "पीछे",
    "pa": "ਪਿੱਛੇ",
    "ta": "பின்செல்",
    "te": "వెనుకకు",
  },
  "All Portals": {
    "hi": "सभी पोर्टल",
    "pa": "ਸਾਰੇ ਪੋਰਟਲ",
    "ta": "அனைத்து போர்டல்கள்",
    "te": "అన్ని పోర్టల్‌లు",
  },
  "Portals": {
    "hi": "पोर्टल",
    "pa": "ਪੋਰਟਲ",
    "ta": "போர்டல்கள்",
    "te": "పోర్టల్‌లు",
  },
  "Home": {
    "hi": "होम",
    "pa": "ਹੋਮ",
    "ta": "முகப்பு",
    "te": "హోమ్",
  },
  "Records": {
    "hi": "रिकॉर्ड",
    "pa": "ਰਿਕਾਰਡ",
    "ta": "பதிவுகள்",
    "te": "రికార్డులు",
  },
  "Health": {
    "hi": "स्वास्थ्य",
    "pa": "ਸਿਹਤ",
    "ta": "நலம்",
    "te": "ఆరోగ్యం",
  },
  "Yoga": {
    "hi": "योग",
    "pa": "ਯੋਗਾ",
    "ta": "யோகா",
    "te": "యోగా",
  },
  "Nurse": {
    "hi": "नर्स",
    "pa": "ਨਰਸ",
    "ta": "செவிலியர்",
    "te": "నర్సు",
  },
  "HQ": {
    "hi": "मुख्यालय",
    "pa": "ਮੁੱਖ ਦਫ਼ਤਰ",
    "ta": "தலைமையகம்",
    "te": "ప్రధాన కార్యాలయం",
  },
  "Operations": {
    "hi": "संचालन",
    "pa": "ਕਾਰਜ",
    "ta": "செயல்பாடுகள்",
    "te": "నిర్వహణ",
  },
  "In-app notifications": {
    "hi": "ऐप सूचनाएँ",
    "pa": "ਐਪ ਸੂਚਨਾਵਾਂ",
    "ta": "செயலி அறிவிப்புகள்",
    "te": "యాప్ నోటిఫికేషన్‌లు",
  },
  "Notifications": {
    "hi": "सूचनाएँ",
    "pa": "ਸੂਚਨਾਵਾਂ",
    "ta": "அறிவிப்புகள்",
    "te": "నోటిఫికేషన్‌లు",
  },
  "You're all caught up": {
    "hi": "आप पूरी तरह अपडेट हैं",
    "pa": "ਤੁਸੀਂ ਪੂਰੀ ਤਰ੍ਹਾਂ ਅੱਪਡੇਟ ਹੋ",
    "ta": "நீங்கள் அனைத்தையும் பார்த்துவிட்டீர்கள்",
    "te": "మీరు అన్నీ చూశారు",
  },
  "New care updates will appear here.": {
    "hi": "नए देखभाल अपडेट यहाँ दिखेंगे।",
    "pa": "ਨਵੇਂ ਸੰਭਾਲ ਅੱਪਡੇਟ ਇੱਥੇ ਦਿਸਣਗੇ।",
    "ta": "புதிய பராமரிப்பு புதுப்பிப்புகள் இங்கே தோன்றும்.",
    "te": "కొత్త సంరక్షణ అప్‌డేట్‌లు ఇక్కడ కనిపిస్తాయి.",
  },
  "Medicine reminders": {
    "hi": "दवा अनुस्मारक",
    "pa": "ਦਵਾਈ ਯਾਦ-ਦਹਾਨੀਆਂ",
    "ta": "மருந்து நினைவூட்டல்கள்",
    "te": "మందుల రిమైండర్లు",
  },
  "Good morning,": {
    "hi": "सुप्रभात,",
    "pa": "ਸ਼ੁਭ ਸਵੇਰ,",
    "ta": "காலை வணக்கம்,",
    "te": "శుభోదయం,",
  },
  "Good afternoon,": {
    "hi": "नमस्कार,",
    "pa": "ਸ਼ੁਭ ਦੁਪਹਿਰ,",
    "ta": "மதிய வணக்கம்,",
    "te": "శుభ మధ్యాహ్నం,",
  },
  "Good evening,": {
    "hi": "शुभ संध्या,",
    "pa": "ਸ਼ੁਭ ਸ਼ਾਮ,",
    "ta": "மாலை வணக்கம்,",
    "te": "శుభ సాయంత్రం,",
  },
  "Good night,": {
    "hi": "शुभ रात्रि,",
    "pa": "ਸ਼ੁਭ ਰਾਤ,",
    "ta": "இனிய இரவு,",
    "te": "శుభ రాత్రి,",
  },

  // Portal & Home Screen Strings
  "JEEVIKA": {
    "hi": "जीविका",
    "pa": "ਜੀਵਿਕਾ",
    "ta": "ஜீவிகா",
    "te": "జీవిక",
  },
  "Connected AYUSH & Modern Clinical AI Platform": {
    "hi": "एकीकृत आयुष एवं आधुनिक क्लिनिकल एआई प्लेटफ़ॉर्म",
    "pa": "ਏਕੀਕ੍ਰਿਤ ਆਯੁਸ਼ ਅਤੇ ਆਧੁਨਿਕ ਕਲੀਨਿਕਲ AI ਪਲੇਟਫਾਰਮ",
    "ta": "இணைந்த ஆயுஷ் மற்றும் நவீன மருத்துவ AI தளம்",
    "te": "అనుసంధానిత ఆయుష్ & ఆధునిక క్లినికల్ AI వేదిక",
  },
  "Health Modules": {
    "hi": "स्वास्थ्य मॉड्यूल",
    "pa": "ਸਿਹਤ ਮਾਡਿਊਲ",
    "ta": "சுகாதார தொகுதிகள்",
    "te": "ఆరోగ్య మాడ్యూల్స్",
  },
  "Clinical Operations": {
    "hi": "क्लिनिकल संचालन",
    "pa": "ਕਲੀਨਿਕਲ ਕਾਰਜ",
    "ta": "மருத்துவ செயல்பாடுகள்",
    "te": "క్లినికల్ కార్యకలాపాలు",
  },
  "Get My Reports": {
    "hi": "मेरी रिपोर्ट देखें",
    "pa": "ਮੇਰੀਆਂ ਰਿਪੋਰਟਾਂ ਦੇਖੋ",
    "ta": "என் அறிக்கைகளைப் பெறுக",
    "te": "నా నివేదికలు పొందండి",
  },
  "Medicines Prescribed": {
    "hi": "निर्धारित दवाएँ",
    "pa": "ਤਜਵੀਜ਼ ਕੀਤੀਆਂ ਦਵਾਈਆਂ",
    "ta": "பரிந்துரைக்கப்பட்ட மருந்துகள்",
    "te": "సూచించిన మందులు",
  },

  // Auth & Registration
  "Sign In": {
    "hi": "साइन इन करें",
    "pa": "ਸਾਈਨ ਇਨ ਕਰੋ",
    "ta": "உள்நுழைக",
    "te": "సైన్ ఇన్",
  },
  "Sign In with ABHA / Email": {
    "hi": "आभा / ईमेल से साइन इन करें",
    "pa": "ABHA / ਈਮੇਲ ਨਾਲ ਸਾਈਨ ਇਨ ਕਰੋ",
    "ta": "ABHA / மின்னஞ்சல் மூலம் உள்நுழைக",
    "te": "ABHA / ఇమెయిల్‌తో సైన్ ఇన్ చేయండి",
  },
  "Mobile Phone": {
    "hi": "मोबाइल फ़ोन",
    "pa": "ਮੋਬਾਈਲ ਫ਼ੋਨ",
    "ta": "கைபேசி",
    "te": "మొబైల్ ఫోన్",
  },
  "Email / ABHA": {
    "hi": "ईमेल / आभा",
    "pa": "ਈਮੇਲ / ABHA",
    "ta": "மின்னஞ்சல் / ABHA",
    "te": "ఇమెయిల్ / ABHA",
  },
  "Mobile Number": {
    "hi": "मोबाइल नंबर",
    "pa": "ਮੋਬਾਈਲ ਨੰਬਰ",
    "ta": "கைபேசி எண்",
    "te": "మొబైల్ నంబర్",
  },
  "Password / 6-digit PIN": {
    "hi": "पासवर्ड / 6-अंकीय पिन",
    "pa": "ਪਾਸਵਰਡ / 6-ਅੰਕੀ ਪਿੰਨ",
    "ta": "கடவுச்சொல் / 6 இலக்க PIN",
    "te": "పాస్‌వర్డ్ / 6-అంకెల PIN",
  },
  "Email or ABHA Address": {
    "hi": "ईमेल या आभा पता",
    "pa": "ਈਮੇਲ ਜਾਂ ABHA ਪਤਾ",
    "ta": "மின்னஞ்சல் அல்லது ABHA முகவரி",
    "te": "ఇమెయిల్ లేదా ABHA చిరునామా",
  },
  "Password": {
    "hi": "पासवर्ड",
    "pa": "ਪਾਸਵਰਡ",
    "ta": "கடவுச்சொல்",
    "te": "పాస్‌వర్డ్",
  },
  "Instant Demo Patient": {
    "hi": "त्वरित डेमो मरीज़",
    "pa": "ਤੁਰੰਤ ਡੈਮੋ ਮਰੀਜ਼",
    "ta": "உடனடி டெமோ நோயாளர்",
    "te": "తక్షణ డెమో రోగి",
  },
  "Launch": {
    "hi": "शुरू करें",
    "pa": "ਸ਼ੁਰੂ ਕਰੋ",
    "ta": "தொடங்கு",
    "te": "ప్రారంభించు",
  },
  "New to Jeevika? ": {
    "hi": "जीविका पर नए हैं? ",
    "pa": "ਜੀਵਿਕਾ 'ਤੇ ਨਵੇਂ ਹੋ? ",
    "ta": "ஜீவிகாவிற்கு புதியவரா? ",
    "te": "జీవికకు కొత్తవారా? ",
  },
  "Create Patient Account": {
    "hi": "मरीज़ खाता बनाएँ",
    "pa": "ਮਰੀਜ਼ ਖਾਤਾ ਬਣਾਓ",
    "ta": "நோயாளர் கணக்கை உருவாக்கவும்",
    "te": "రోగి ఖాతాను సృష్టించండి",
  },
  "Create Patient Profile": {
    "hi": "मरीज़ प्रोफ़ाइल बनाएँ",
    "pa": "ਮਰੀਜ਼ ਪ੍ਰੋਫਾਈਲ ਬਣਾਓ",
    "ta": "நோயாளர் சுயவிவரத்தை உருவாக்கவும்",
    "te": "రోగి ప్రొఫైల్ సృష్టించండి",
  },
  "Join Jeevika Healthcare": {
    "hi": "जीविका हेल्थकेयर से जुड़ें",
    "pa": "ਜੀਵਿਕਾ ਹੈਲਥਕੇਅਰ ਨਾਲ ਜੁੜੋ",
    "ta": "ஜீவிகா சுகாதாரத்தில் சேருங்கள்",
    "te": "జీవిక హెల్త్‌కేర్‌లో చేరండి",
  },
  "Your data is safeguarded under the Digital Personal Data Protection (DPDP) Act 2023.": {
    "hi": "आपका डेटा डिजिटल व्यक्तिगत डेटा संरक्षण (DPDP) अधिनियम 2023 के तहत सुरक्षित है।",
    "pa": "ਤੁਹਾਡਾ ਡੇਟਾ ਡਿਜੀਟਲ ਨਿੱਜੀ ਡੇਟਾ ਸੁਰੱਖਿਆ (DPDP) ਐਕਟ 2023 ਅਧੀਨ ਸੁਰੱਖਿਅਤ ਹੈ।",
    "ta": "உங்கள் தரவு டிஜிட்டல் தனிநபர் தரவு பாதுகாப்பு (DPDP) சட்டம் 2023-ன் கீழ் பாதுகாக்கப்படுகிறது.",
    "te": "మీ డేటా డిజిటల్ వ్యక్తిగత డేటా రక్షణ (DPDP) చట్టం 2023 కింద భద్రపరచబడింది.",
  },
  "Full Name *": {
    "hi": "पूरा नाम *",
    "pa": "ਪੂਰਾ ਨਾਮ *",
    "ta": "முழு பெயர் *",
    "te": "పూర్తి పేరు *",
  },
  "Enter your full name": {
    "hi": "अपना पूरा नाम दर्ज करें",
    "pa": "ਆਪਣਾ ਪੂਰਾ ਨਾਮ ਦਰਜ ਕਰੋ",
    "ta": "உங்கள் முழு பெயரை உள்ளிடவும்",
    "te": "మీ పూర్తి పేరును నమోదు చేయండి",
  },
  "Mobile Number (10 digits) *": {
    "hi": "मोबाइल नंबर (10 अंक) *",
    "pa": "ਮੋਬਾਈਲ ਨੰਬਰ (10 ਅੰਕ) *",
    "ta": "கைபேசி எண் (10 இலக்கங்கள்) *",
    "te": "మొబైల్ నంబర్ (10 అంకెలు) *",
  },
  "Enter a valid 10-digit mobile number": {
    "hi": "मान्य 10-अंकीय मोबाइल नंबर दर्ज करें",
    "pa": "ਇੱਕ ਵੈਧ 10-ਅੰਕੀ ਮੋਬਾਈਲ ਨੰਬਰ ਦਰਜ ਕਰੋ",
    "ta": "செல்லுபடியாகும் 10 இலக்க கைபேசி எண்ணை உள்ளிடவும்",
    "te": "చెల్లుబాటు అయ్యే 10-అంకెల మొబైల్ నంబర్ నమోదు చేయండి",
  },
  "Female": {
    "hi": "महिला",
    "pa": "ਔਰਤ",
    "ta": "பெண்",
    "te": "స్త్రీ",
  },
  "Male": {
    "hi": "पुरुष",
    "pa": "ਮਰਦ",
    "ta": "ஆண்",
    "te": "పురుஷుడు",
  },
  "Other": {
    "hi": "अन्य",
    "pa": "ਹੋਰ",
    "ta": "மற்றவை",
    "te": "ఇతర",
  },
  "ABHA ID (Optional)": {
    "hi": "आभा आईडी (वैकल्पिक)",
    "pa": "ABHA ID (ਵਿਕਲਪਿਕ)",
    "ta": "ABHA ID (விருப்பமானது)",
    "te": "ABHA ID (ఐచ్ఛికం)",
  },
  "Password (12–128 characters) *": {
    "hi": "पासवर्ड (12–128 अक्षर) *",
    "pa": "ਪਾਸਵਰਡ (12–128 ਅੱਖਰ) *",
    "ta": "கடவுச்சொல் (12–128 எழுத்துக்கள்) *",
    "te": "పాస్‌వర్డ్ (12–128 అక్షరాలు) *",
  },
  "Password must be 12–128 characters": {
    "hi": "पासवर्ड 12–128 अक्षरों का होना चाहिए",
    "pa": "ਪਾਸਵਰਡ 12–128 ਅੱਖਰਾਂ ਦਾ ਹੋਣਾ ਚਾਹੀਦਾ ਹੈ",
    "ta": "கடவுச்சொல் 12–128 எழுத்துக்களாக இருக்க வேண்டும்",
    "te": "పాస్‌వర్డ్ 12–128 అక్షరాలు ఉండాలి",
  },
  "Confirm Password *": {
    "hi": "पासवर्ड की पुष्टि करें *",
    "pa": "ਪਾਸਵਰਡ ਪੱਕਾ ਕਰੋ *",
    "ta": "கடவுச்சொல்லை உறுதிப்படுத்தவும் *",
    "te": "పాస్‌వర్డ్‌ను నిర్ధారించండి *",
  },
  "Passwords do not match": {
    "hi": "पासवर्ड मेल नहीं खाते",
    "pa": "ਪਾਸਵਰਡ ਮੇਲ ਨਹੀਂ ਖਾਂਦੇ",
    "ta": "கடவுச்சொற்கள் பொருந்தவில்லை",
    "te": "పాస్‌వర్డ్‌లు సరిపోలలేదు",
  },
  "I consent to Jeevika storing my health and biometric data securely under ABDM standards and DPDP Act 2023.": {
    "hi": "मैं ABDM मानकों और DPDP अधिनियम 2023 के तहत जीविका द्वारा अपने स्वास्थ्य और बायोमेट्रिक डेटा को सुरक्षित रूप से संग्रहीत करने की सहमति देता/देती हूँ।",
    "pa": "ਮੈਂ ABDM ਮਿਆਰਾਂ ਅਤੇ DPDP ਐਕਟ 2023 ਅਧੀਨ ਜੀਵਿਕਾ ਵੱਲੋਂ ਆਪਣਾ ਸਿਹਤ ਅਤੇ ਬਾਇਓਮੈਟ੍ਰਿਕ ਡੇਟਾ ਸੁਰੱਖਿਅਤ ਰੱਖਣ ਲਈ ਸਹਿਮਤੀ ਦਿੰਦਾ/ਦਿੰਦੀ ਹਾਂ।",
    "ta": "ABDM தரநிலைகள் மற்றும் DPDP சட்டம் 2023-ன் கீழ் எனது உடல்நலம் மற்றும் பயோமெட்ரிக் தரவை பாதுகாப்பாகச் சேமிக்க ஜீவிகாவிற்கு சம்மதம் அளிக்கிறேன்.",
    "te": "ABDM ప్రమాణాలు మరియు DPDP చట్టం 2023 కింద నా ఆరోగ్య మరియు బయోమెట్రిక్ డేటాను సురక్షితంగా నిల్వ చేయడానికి జీవికకు అంగీకరిస్తున్నాను.",
  },
  "Continue to Onboarding": {
    "hi": "ऑनबोर्डिंग जारी रखें",
    "pa": "ਆਨਬੋਰਡਿੰਗ ਜਾਰੀ ਰੱਖੋ",
    "ta": "ஆன்போர்டிங்கிற்கு தொடரவும்",
    "te": "ఆన్‌బోర్డింగ్‌కు కొనసాగండి",
  },

  // Staff / Clinical / Intake / Module Headers
  "Doctor Consultation & Rx Co-Pilot": {
    "hi": "चिकित्सक परामर्श एवं Rx सह-पायलट",
    "pa": "ਡਾਕਟਰ ਸਲਾਹ-ਮਸ਼ਵਰਾ ਅਤੇ Rx ਕੋ-ਪਾਇਲਟ",
    "ta": "மருத்துவர் ஆலோசனை & Rx துணை",
    "te": "వైద్యుల సంప్రదింపు & Rx కో-పైలట్",
  },
  "Nurse & Triage": {
    "hi": "नर्स एवं ट्राइएज",
    "pa": "ਨਰਸ ਅਤੇ ਟ੍ਰਾਏਜ",
    "ta": "செவிலியர் & அவசர தரம் பிரிப்பு",
    "te": "నర్సు & ట్రయాజ్",
  },
  "Nurse Station: Rapid Triage & IPD": {
    "hi": "नर्स स्टेशन: त्वरित ट्राइएज और IPD",
    "pa": "ਨਰਸ ਸਟੇਸ਼ਨ: ਤੁਰੰਤ ਟ੍ਰਾਏਜ ਅਤੇ IPD",
    "ta": "செவிலியர் நிலையம்: விரைவு தரம் பிரிப்பு & IPD",
    "te": "నర్సు స్టేషన్: త్వరిత ట్రయాజ్ & IPD",
  },
  "Command Center": {
    "hi": "कमांड सेंटर",
    "pa": "ਕਮਾਂਡ ਸੈਂਟਰ",
    "ta": "கட்டளை மையம்",
    "te": "కమాండ్ సెంటర్",
  },
  "Executive Command & Telemetry": {
    "hi": "कार्यकारी कमांड और टेलीमेट्री",
    "pa": "ਕਾਰਜਕਾਰੀ ਕਮਾਂਡ ਅਤੇ ਟੈਲੀਮੈਟਰੀ",
    "ta": "நிர்வாக கட்டளை & டெலிமெட்ரி",
    "te": "ఎగ్జిక్యూటివ్ కమాండ్ & టెలిమెట్రీ",
  },
  "Multi-Clinic Network Overview": {
    "hi": "मल्टी-क्लिनिक नेटवर्क अवलोकन",
    "pa": "ਮਲਟੀ-ਕਲੀਨਿਕ ਨੈੱਟਵਰਕ ਝਲਕ",
    "ta": "பன்முக கிளினிக் வலையமைப்பு கண்ணோட்டம்",
    "te": "మల్టీ-క్లినిక్ నెట్‌వర్క్ అవలోకనం",
  },
  "Total Bed Occupancy": {
    "hi": "कुल बेड उपलब्धता उपयोग",
    "pa": "ਕੁੱਲ ਬੈੱਡ ਵਰਤੋਂ",
    "ta": "மொத்த படுக்கை பயன்பாடு",
    "te": "మొత్తం పడకల ఆక్యుపెన్సీ",
  },
  "Daily Outpatients": {
    "hi": "दैनिक बाह्य रोगी",
    "pa": "ਰੋਜ਼ਾਨਾ ਬਾਹਰੀ ਮਰੀਜ਼",
    "ta": "தினசரி வெளிநோயாளிகள்",
    "te": "రోజువారీ ఔట్‌పేషెంట్లు",
  },
  "Consolidated Revenue": {
    "hi": "समेकित राजस्व",
    "pa": "ਕੁੱਲ ਮਾਲੀਆ",
    "ta": "ஒருங்கிணைந்த வருவாய்",
    "te": "సమీకృత ఆదాయం",
  },
  "Active Clinicians": {
    "hi": "सक्रिय चिकित्सक",
    "pa": "ਸਰਗਰਮ ਡਾਕਟਰ",
    "ta": "செயலில் உள்ள மருத்துவர்கள்",
    "te": "క్రియాశీల వైద్యులు",
  },
  "Clinic Operations": {
    "hi": "क्लिनिक संचालन",
    "pa": "ਕਲੀਨਿਕ ਕਾਰਜ",
    "ta": "கிளினிக் செயல்பாடுகள்",
    "te": "క్లినిక్ నిర్వహణ",
  },

  // Intake Kiosk
  "Step 1: Patient Identification": {
    "hi": "चरण 1: मरीज़ पहचान",
    "pa": "ਕਦਮ 1: ਮਰੀਜ਼ ਦੀ ਪਛਾਣ",
    "ta": "படி 1: நோயாளர் அடையாளம்",
    "te": "దశ 1: రోగి గుర్తింపు",
  },
  "Step 2: Intake Interview": {
    "hi": "चरण 2: स्वास्थ्य साक्षात्कार",
    "pa": "ਕਦਮ 2: ਸਿਹਤ ਇੰਟਰਵਿਊ",
    "ta": "படி 2: சுகாதார நேர்காணல்",
    "te": "దశ 2: ఆరోగ్య ఇంటర్వ్యూ",
  },
  "Step 3: Document Digitization": {
    "hi": "चरण 3: दस्तावेज़ डिजिटलीकरण",
    "pa": "ਕਦਮ 3: ਦਸਤਾਵੇਜ਼ ਡਿਜੀਟਲਾਈਜ਼ੇਸ਼ਨ",
    "ta": "படி 3: ஆவண டிஜிட்டல்மயமாக்கல்",
    "te": "దశ 3: పత్రాల డిజిటలైజేషన్",
  },
  "Step 4: Structured SOAP Note": {
    "hi": "चरण 4: संरचित SOAP नोट",
    "pa": "ਕਦਮ 4: ਢਾਂਚਾਗਤ SOAP ਨੋਟ",
    "ta": "படி 4: கட்டமைக்கப்பட்ட SOAP குறிப்பு",
    "te": "దశ 4: నిర్మాణాత్మక SOAP నోట్",
  },
  "Proceed to Document Scan": {
    "hi": "दस्तावेज़ स्कैन पर आगे बढ़ें",
    "pa": "ਦਸਤਾਵੇਜ਼ ਸਕੈਨ 'ਤੇ ਅੱਗੇ ਵਧੋ",
    "ta": "ஆவண ஸ்கேனுக்குச் செல்லவும்",
    "te": "పత్రం స్కాన్‌కు కొనసాగండి",
  },
  "Clinical Ontology: ": {
    "hi": "चिकित्सा प्रणाली: ",
    "pa": "ਕਲੀਨਿਕਲ ਪ੍ਰਣਾਲੀ: ",
    "ta": "மருத்துவ முறை: ",
    "te": "క్లినికల్ విధానం: ",
  },
  "Allopathy (Western Medicine)": {
    "hi": "एलोपैथी (आधुनिक चिकित्सा)",
    "pa": "ਐਲੋਪੈਥੀ (ਆਧੁਨਿਕ ਦਵਾਈ)",
    "ta": "அலோபதி (நவீன மருத்துவம்)",
    "te": "అలోపతి (ఆధునిక వైద్యం)",
  },
  "Combined": {
    "hi": "संयुक्त",
    "pa": "ਸਾਂਝਾ",
    "ta": "ஒருங்கிணைந்த",
    "te": "సంయుక్త",
  },
  "Ayurvedic": {
    "hi": "आयुर्वेदिक",
    "pa": "ਆਯੁਰਵੈਦਿਕ",
    "ta": "ஆயுர்வேத",
    "te": "ఆయుర్వేద",
  },
  "Document scanning unavailable": {
    "hi": "दस्तावेज़ स्कैनिंग उपलब्ध नहीं है",
    "pa": "ਦਸਤਾਵੇਜ਼ ਸਕੈਨਿੰਗ ਉਪਲਬਧ ਨਹੀਂ ਹੈ",
    "ta": "ஆவண ஸ்கேனிங் கிடைக்கவில்லை",
    "te": "పత్రం స్కానింగ్ అందుబాటులో లేదు",
  },
  "Please show your document to clinic staff for review.": {
    "hi": "कृपया समीक्षा के लिए अपना दस्तावेज़ क्लिनिक कर्मचारियों को दिखाएँ।",
    "pa": "ਕਿਰਪਾ ਕਰਕੇ ਜਾਂਚ ਲਈ ਆਪਣਾ ਦਸਤਾਵੇਜ਼ ਕਲੀਨਿਕ ਸਟਾਫ ਨੂੰ ਦਿਖਾਓ।",
    "ta": "ஆய்விற்காக உங்கள் ஆவணத்தை கிளினிக் ஊழியர்களிடம் காட்டவும்.",
    "te": "సమీక్ష కోసం దయచేసి మీ పత్రాన్ని క్లినిక్ సిబ్బందికి చూపించండి.",
  },
  "Document review": {
    "hi": "दस्तावेज़ समीक्षा",
    "pa": "ਦਸਤਾਵੇਜ਼ ਸਮੀਖਿਆ",
    "ta": "ஆவண மதிப்பாய்வு",
    "te": "పత్ర సమీక్ష",
  },
  "Capture & Digitize Prescription": {
    "hi": "पर्चा कैप्चर और डिजिटाइज़ करें",
    "pa": "ਪਰਚੀ ਕੈਪਚਰ ਅਤੇ ਡਿਜੀਟਾਈਜ਼ ਕਰੋ",
    "ta": "மருந்துச்சீட்டைப் பிடித்து டிஜிட்டல் மயமாக்குக",
    "te": "ప్రిస్క్రిప్షన్‌ను క్యాప్చర్ చేసి డిజిటైజ్ చేయండి",
  },
  "Synthesized Clinical Intake Summary": {
    "hi": "संकलित क्लिनिकल इनटेक सारांश",
    "pa": "ਸੰਕਲਿਤ ਕਲੀਨਿਕਲ ਇਨਟੇਕ ਸਾਰ",
    "ta": "ஒருங்கிணைந்த மருத்துவ உட்கொள்ளல் சுருக்கம்",
    "te": "సంకలిత క్లినికల్ ఇన్‌టేక్ సారాంశం",
  },
  "Intake Complete & Token Issued": {
    "hi": "पंजीकरण पूर्ण और टोकन जारी",
    "pa": "ਰਜਿਸਟ੍ਰੇਸ਼ਨ ਪੂਰੀ ਅਤੇ ਟੋਕਨ ਜਾਰੀ",
    "ta": "பதிவு முடிந்தது & டோக்கன் வழங்கப்பட்டது",
    "te": "నమోదు పూర్తయింది & టోకెన్ జారీ చేయబడింది",
  },
  "Queue Token Unavailable": {
    "hi": "कतार टोकन उपलब्ध नहीं है",
    "pa": "ਕਤਾਰ ਟੋਕਨ ਉਪਲਬਧ ਨਹੀਂ",
    "ta": "வரிசை டோக்கன் கிடைக்கவில்லை",
    "te": "క్యూ టోకెన్ అందుబాటులో లేదు",
  },
  "YOUR OPD TOKEN NUMBER": {
    "hi": "आपका OPD टोकन नंबर",
    "pa": "ਤੁਹਾਡਾ OPD ਟੋਕਨ ਨੰਬਰ",
    "ta": "உங்கள் OPD டோக்கன் எண்",
    "te": "మీ OPD టోకెన్ నంబర్",
  },
  "Start Next Patient Intake": {
    "hi": "अगले मरीज़ का पंजीकरण शुरू करें",
    "pa": "ਅਗਲੇ ਮਰੀਜ਼ ਦੀ ਰਜਿਸਟ੍ਰੇਸ਼ਨ ਸ਼ੁਰੂ ਕਰੋ",
    "ta": "அடுத்த நோயாளர் பதிவைத் தொடங்கவும்",
    "te": "తదుపరి రోగి నమోదు ప్రారంభించండి",
  },

  // Prescriptions & Adherence
  "My Prescription & Medicine Reminders": {
    "hi": "मेरा पर्चा और दवा अनुस्मारक",
    "pa": "ਮੇਰੀ ਪਰਚੀ ਅਤੇ ਦਵਾਈ ਯਾਦ-ਦਹਾਨੀ",
    "ta": "என் மருந்துச்சீட்டு & நினைவூட்டல்கள்",
    "te": "నా ప్రిస్క్రిప్షన్ & మందుల రిమైండర్లు",
  },
  "Dosage Adherence & Streak": {
    "hi": "खुराक पालन और लकीर",
    "pa": "ਖੁਰਾਕ ਪਾਲਣਾ ਅਤੇ ਲਗਾਤਾਰਤਾ",
    "ta": "மருந்து அளவு கடைப்பிடிப்பு",
    "te": "మోతాదు నియమం & వరుస",
  },
  "Reminder Times": {
    "hi": "अनुस्मारक समय",
    "pa": "ਯਾਦ-ਦਹਾਨੀ ਸਮਾਂ",
    "ta": "நினைவூட்டல் நேரம்",
    "te": "రిమైండర్ సమయాలు",
  },
  "Headquarters Command": {
    "hi": "मुख्यालय कमांड",
    "pa": "ਮੁੱਖ ਦਫ਼ਤਰ ਕਮਾਂਡ",
    "ta": "தலைமையக கட்டளை",
    "te": "ప్రధాన కార్యాలయ కమాండ్",
  },
  "Doctor Consultation": {
    "hi": "चिकित्सक परामर्श",
    "pa": "ਡਾਕਟਰ ਸਲਾਹ-ਮਸ਼ਵਰਾ",
    "ta": "மருத்துவர் ஆலோசனை",
    "te": "వైద్యుల సంప్రదింపు",
  },
  "Clinical Management": {
    "hi": "क्लिनिकल प्रबंधन",
    "pa": "ਕਲੀਨਿਕਲ ਪ੍ਰਬੰਧਨ",
    "ta": "மருத்துவ மேலாண்மை",
    "te": "క్లినికల్ నిర్వహణ",
  },
  "Somatic Yoga & Mobility Therapy": {
    "hi": "सोमैटिक योग और गतिशीलता चिकित्सा",
    "pa": "ਸੋਮੈਟਿਕ ਯੋਗਾ ਅਤੇ ਗਤੀਸ਼ੀਲਤਾ ਥੈਰੇਪੀ",
    "ta": "சோமாடிக் யோகா & இயக்க சிகிச்சை",
    "te": "సోమాటిక్ యోగా & చలన చికిత్స",
  },
  "Menstrual & Maternal Cycle Tracking": {
    "hi": "मासिक धर्म एवं मातृ चक्र ट्रैकिंग",
    "pa": "ਮਾਹਵਾਰੀ ਅਤੇ ਜਣੇਪਾ ਚੱਕਰ ਟਰੈਕਿੰਗ",
    "ta": "மாதவிடாய் & தாய்மை சுழற்சி கண்காணிப்பு",
    "te": "రుతుచక్ర & మాతృ చక్ర ట్రాకింగ్",
  },
  "Live Better. Age Healthier.": {
    "hi": "बेहतर जिएँ। स्वस्थ उम्र बढ़ाएँ।",
    "pa": "ਬਿਹਤਰ ਜੀਓ। ਸਿਹਤਮੰਦ ਉਮਰ ਵਧਾਓ।",
    "ta": "நன்றாக வாழுங்கள். ஆரோக்கியமாக முதுமையடையுங்கள்.",
    "te": "మెరుగ్గా జీవించండి. ఆరోగ్యంగా వయస్సు పెరగండి.",
  },
  "My Prescriptions & Reminders": {
    "hi": "मेरे नुस्खे और अनुस्मारक",
    "pa": "ਮੇਰੀਆਂ ਪਰਚੀਆਂ ਅਤੇ ਯਾਦ-ਦਹਾਨੀਆਂ",
    "ta": "என் மருந்துச்சீட்டுகள் & நினைவூட்டல்கள்",
    "te": "నా ప్రిస్క్రిప్షన్లు & రిమైండర్లు",
  },
  "Personalized AYUSH & Allopathic Care Schedule": {
    "hi": "व्यक्तिगत आयुष और एलोपैथिक देखभाल समय-सारणी",
    "pa": "ਨਿੱਜੀ ਆਯੁਸ਼ ਅਤੇ ਐਲੋਪੈਥਿਕ ਸੰਭਾਲ ਸੂਚੀ",
    "ta": "தனிப்பயன் ஆயுஷ் & அலோபதி பராமரிப்பு அட்டவணை",
    "te": "వ్యక్తిగత ఆయుష్ & అలోపతి సంరక్షణ షెడ్యూల్",
  },
  "Today's Adherence": {
    "hi": "आज का पालन",
    "pa": "ਅੱਜ ਦੀ ਪਾਲਣਾ",
    "ta": "இன்றைய கடைப்பிடிப்பு",
    "te": "నేటి మందుల నియమం",
  },
  "Day Streak": {
    "hi": "दिन की लकीर",
    "pa": "ਦਿਨ ਦੀ ਲਗਾਤਾਰਤਾ",
    "ta": "நாள் தொடர்ச்சி",
    "te": "రోజుల వరుస",
  },
  "Configure Routine": {
    "hi": "दिनचर्या सेट करें",
    "pa": "ਰੁਟੀਨ ਸੈੱਟ ਕਰੋ",
    "ta": "வழக்கத்தை அமைக்கவும்",
    "te": "దినచర్యను సెట్ చేయండి",
  },
  "Reminder Settings": {
    "hi": "अनुस्मारक सेटिंग्स",
    "pa": "ਯਾਦ-ਦਹਾਨੀ ਸੈਟਿੰਗਾਂ",
    "ta": "நினைவூட்டல் அமைப்புகள்",
    "te": "రిమైండర్ సెట్టింగ్‌లు",
  },

  // HER, Vitalis, Yoga, Women's Health
  "Jeevika HER": {
    "hi": "जीविका HER",
    "pa": "ਜੀਵਿਕਾ HER",
    "ta": "ஜீவிகா HER",
    "te": "జీవిక HER",
  },
  "Your cycle and wellbeing, in one calm space": {
    "hi": "आपका चक्र और स्वास्थ्य, एक शांत स्थान पर",
    "pa": "ਤੁਹਾਡਾ ਚੱਕਰ ਅਤੇ ਤੰਦਰੁਸਤੀ, ਇੱਕ ਸ਼ਾਂਤ ਥਾਂ 'ਤੇ",
    "ta": "உங்கள் சுழற்சி மற்றும் நலம், ஒரே அமைதியான இடத்தில்",
    "te": "మీ చక్రం మరియు ఆరోగ్యం, ఒక ప్రశాంతమైన ప్రదేశంలో",
  },
  "Switch demo profile": {
    "hi": "डेमो प्रोफ़ाइल बदलें",
    "pa": "ਡੈਮੋ ਪ੍ਰੋਫਾਈਲ ਬਦਲੋ",
    "ta": "டெமோ சுயவிவரத்தை மாற்றவும்",
    "te": "డెమో ప్రొఫైల్ మార్చండి",
  },
  "A little care, when you need it": {
    "hi": "जब ज़रूरत हो, तब थोड़ी देखभाल",
    "pa": "ਜਦੋਂ ਲੋੜ ਹੋਵੇ, ਥੋੜ੍ਹੀ ਸੰਭਾਲ",
    "ta": "தேவைப்படும்போது சிறிய அக்கறை",
    "te": "అవసరమైనప్పుడు కొంత సంరక్షణ",
  },
  "Log how you feel": {
    "hi": "अपना अनुभव दर्ज करें",
    "pa": "ਤੁਸੀਂ ਕਿਵੇਂ ਮਹਿਸੂਸ ਕਰਦੇ ਹੋ ਦਰਜ ਕਰੋ",
    "ta": "நீங்கள் எப்படி உணர்கிறீர்கள் எனப் பதியவும்",
    "te": "మీకు ఎలా అనిపిస్తుందో నమోదు చేయండి",
  },
  "Wellness ideas": {
    "hi": "कल्याण विचार",
    "pa": "ਤੰਦਰੁਸਤੀ ਵਿਚਾਰ",
    "ta": "நலன் யோசனைகள்",
    "te": "వెల్‌నెస్ ఆలోచనలు",
  },
  "Cycle history & intervals": {
    "hi": "चक्र इतिहास और अंतराल",
    "pa": "ਚੱਕਰ ਇਤਿਹਾਸ ਅਤੇ ਅੰਤਰਾਲ",
    "ta": "சுழற்சி வரலாறு & இடைவெளிகள்",
    "te": "సైకిల్ చరిత్ర & విరామాలు",
  },
  "Jeevika Vitalis": {
    "hi": "जीविका वाइटलिस",
    "pa": "ਜੀਵਿਕਾ ਵਾਈਟਲਿਸ",
    "ta": "ஜீவிகா வைட்டலிஸ்",
    "te": "జీవిక వైటాలిస్",
  },
  "Proactive Metabolic & Healthspan OS": {
    "hi": "प्रोएक्टिव मेटाबॉलिक और हेल्थस्पैन OS",
    "pa": "ਪ੍ਰੋਐਕਟਿਵ ਮੈਟਾਬੋਲਿਕ ਅਤੇ ਹੈਲਥਸਪੈਨ OS",
    "ta": "முன்னெச்சரிக்கை வளர்சிதை & ஆரோக்கிய ஆயுள் OS",
    "te": "ప్రోయాక్టివ్ మెటబాలిక్ & హెల్త్‌స్పాన్ OS",
  },
  "Health Telemetry & Modifiable Factors": {
    "hi": "स्वास्थ्य टेलीमेट्री और परिवर्तनीय कारक",
    "pa": "ਸਿਹਤ ਟੈਲੀਮੈਟਰੀ ਅਤੇ ਬਦਲਣਯੋਗ ਕਾਰਕ",
    "ta": "சுகாதார டெலிமெட்ரி & மாற்றக்கூடிய காரணிகள்",
    "te": "ఆరోగ్య టెలిమెట్రీ & మార్చగల అంశాలు",
  },
  "Open safety-screened movement recommendations.": {
    "hi": "सुरक्षा-जाँचित गतिविधि अनुशंसाएँ खोलें।",
    "pa": "ਸੁਰੱਖਿਆ-ਜਾਂਚ ਕੀਤੀਆਂ ਗਤੀਵਿਧੀ ਸਿਫ਼ਾਰਸ਼ਾਂ ਖੋਲ੍ਹੋ।",
    "ta": "பாதுகாப்பு-சரிபார்க்கப்பட்ட இயக்கப் பரிந்துரைகளைத் திறக்கவும்.",
    "te": "భద్రతా పరీక్షించిన చలన సిఫార్సులను తెరవండి.",
  },
  "Jeevika Yoga & Movement": {
    "hi": "जीविका योग और गतिविधि",
    "pa": "ਜੀਵਿਕਾ ਯੋਗਾ ਅਤੇ ਗਤੀਵਿਧੀ",
    "ta": "ஜீவிகா யோகா & இயக்கம்",
    "te": "జీవిక యోగా & చలనం",
  },
  "Prakriti-Calibrated Practice": {
    "hi": "प्रकृति-आधारित अभ्यास",
    "pa": "ਪ੍ਰਕਿਰਤੀ-ਅਧਾਰਤ ਅਭਿਆਸ",
    "ta": "பிரகிருதி-அளவிடப்பட்ட பயிற்சி",
    "te": "ప్రకృతి ఆధారిత సాధన",
  },
  "All": {
    "hi": "सभी",
    "pa": "ਸਭ",
    "ta": "அனைத்தும்",
    "te": "అన్నీ",
  },
  "Restorative": {
    "hi": "पुनर्स्थापक",
    "pa": "ਆਰਾਮਦਾਇਕ",
    "ta": "மீட்டெடுக்கும்",
    "te": "పునరుద్ధరణ",
  },
  "Spine & Mobility": {
    "hi": "रीढ़ और लचीलापन",
    "pa": "ਰੀੜ੍ਹ ਅਤੇ ਲਚਕੀਲਾਪਨ",
    "ta": "முதுகெலும்பு & நெகிழ்வுத்தன்மை",
    "te": "వెన్నెముక & చలనశీలత",
  },
  "Pranayama": {
    "hi": "प्राणायाम",
    "pa": "ਪ੍ਰਾਣਾਯਾਮ",
    "ta": "பிராணாயாமம்",
    "te": "ప్రాణాయామం",
  },
  "Chair & Supported": {
    "hi": "कुर्सी व सहारा युक्त",
    "pa": "ਕੁਰਸੀ ਅਤੇ ਸਹਾਰੇ ਵਾਲਾ",
    "ta": "நாற்காலி & ஆதரவு",
    "te": "కుర్చీ & మద్దతు",
  },
  "Women's Health & Cycle Hub": {
    "hi": "महिला स्वास्थ्य एवं चक्र केंद्र",
    "pa": "ਮਹਿਲਾ ਸਿਹਤ ਅਤੇ ਚੱਕਰ ਕੇਂਦਰ",
    "ta": "பெண்கள் நலம் & சுழற்சி மையம்",
    "te": "మహిళా ఆరోగ్యం & సైకిల్ హబ్",
  },
  "Cycle, Medicine & Symptom Solver": {
    "hi": "चक्र, दवा और लक्षण समाधान",
    "pa": "ਚੱਕਰ, ਦਵਾਈ ਅਤੇ ਲੱਛਣ ਹੱਲ",
    "ta": "சுழற்சி, மருந்து & அறிகுறி தீர்வு",
    "te": "సైకిల్, మందులు & లక్షణ పరిష్కారం",
  },
};

/// Compact language picker button for AppBars and auth headers without overflow on narrow screens.
class AppLanguageButton extends ConsumerWidget {
  final bool darkSurface;

  const AppLanguageButton({super.key, this.darkSurface = false});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final activeCode = ref.watch(appLocaleProvider);
    final l10n = AppLocalizations(activeCode);
    final option = l10n.currentOption;

    return Tooltip(
      message: l10n.t("Select language"),
      child: PopupMenuButton<String>(
        initialValue: option.code,
        tooltip: l10n.t("Select language"),
        onSelected: (code) {
          ref.read(appLocaleProvider.notifier).setLocale(code);
        },
        itemBuilder: (context) => supportedAppLocales
            .map(
              (lang) => PopupMenuItem<String>(
                value: lang.code,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      lang.code == option.code
                          ? Icons.check_rounded
                          : Icons.translate_rounded,
                      size: 16,
                      color: lang.code == option.code
                          ? const Color(0xFF087D71)
                          : const Color(0xFF64748B),
                    ),
                    const SizedBox(width: 8),
                    Text(
                      lang.nativeLabel,
                      style: TextStyle(
                        fontWeight: lang.code == option.code
                            ? FontWeight.w700
                            : FontWeight.w500,
                      ),
                    ),
                  ],
                ),
              ),
            )
            .toList(),
        child: Container(
          margin: const EdgeInsets.symmetric(horizontal: 2, vertical: 4),
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
          decoration: BoxDecoration(
            color: darkSurface ? Colors.white10 : const Color(0xFFF1F5F9),
            borderRadius: BorderRadius.circular(8),
            border: Border.all(
              color: darkSurface ? Colors.white24 : const Color(0xFFCBD5E1),
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.language_rounded,
                size: 14,
                color: darkSurface ? Colors.white : const Color(0xFF087D71),
              ),
              const SizedBox(width: 4),
              Text(
                option.shortCode,
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w700,
                  color: darkSurface ? Colors.white : const Color(0xFF0F172A),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
