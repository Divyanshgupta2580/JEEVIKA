import { websiteCompleteCopy } from "./website-complete";
import { websiteTeluguPart1 } from "./website-telugu-part1";
import { websiteTeluguPart2 } from "./website-telugu-part2";
import { websiteTeluguPart3 } from "./website-telugu-part3";
import { websiteTeluguPart4 } from "./website-telugu-part4";

const websiteCompleteTelugu: Record<string, string> = Object.fromEntries(
  Object.entries(websiteCompleteCopy).map(([english, entry]) => [
    english,
    entry["te-IN"],
  ]),
);

// Unreviewed static UI dictionary entries — native-speaker and clinician review recommended before clinical use.
export const websiteTeluguCopy: Readonly<Record<string, string>> = {
  "Skip to content": "విషయానికి వెళ్లండి",
  "Choose language": "భాషను ఎంచుకోండి",
  Language: "భాష",
  Continue: "కొనసాగించండి",
  Back: "వెనక్కి",
  Cancel: "రద్దు చేయండి",
  "Sign In": "సైన్ ఇన్ చేయండి",
  "Staff Email": "సిబ్బంది ఈమెయిల్",
  Password: "పాస్‌వర్డ్",
  "Sign Out": "సైన్ అవుట్ చేయండి",
  "Try again": "మళ్లీ ప్రయత్నించండి",
  "Verification code": "ధృవీకరణ కోడ్",
  "Verify code": "కోడ్‌ను ధృవీకరించండి",
  "Daily Check-In": "రోజువారీ ఆరోగ్య నమోదు",
  Prescriptions: "వైద్య చీటీలు",
  Medicines: "మందులు",
  "Original signed instructions": "సంతకం చేసిన అసలు సూచనలు",
  "Monitoring approved through": "పర్యవేక్షణకు ఈ తేదీ వరకు అనుమతి ఉంది",
  "Patient Intake Queue": "రోగుల నమోదు వరుస",
  "Clinical translation": "వైద్య సమాచార అనువాదం",
  "Translation language": "అనువాద భాష",
  "Original source": "అసలు సమాచారం",
  "Machine translation": "యంత్ర అనువాదం",
  "Translate intake symptoms": "నమోదైన లక్షణాలను అనువదించండి",
  "Translate signed note": "సంతకం చేసిన గమనికను అనువదించండి",
  "Signed care explanations": "సంతకం చేసిన చికిత్స సూచనల వివరణలు",
  "Signed medicine": "సంతకం చేసిన చీటీలోని మందు",
  "Prepare draft from intake": "నమోదైన సమాచారం నుంచి ముసాయిదా సిద్ధం చేయండి",
  "Review catalogue options": "మందుల జాబితాలోని ఎంపికలను పరిశీలించండి",
  ...websiteTeluguPart1,
  ...websiteTeluguPart2,
  ...websiteTeluguPart3,
  ...websiteTeluguPart4,
  ...websiteCompleteTelugu,
};
