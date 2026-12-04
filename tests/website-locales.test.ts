import { expect, it } from "vitest";
import {
  translateWebsiteCopy,
  websiteCopyCoverage,
  websiteLocales,
} from "../packages/i18n/website";

it("offers Telugu with reversible fixed copy and an explicit English fallback", () => {
  expect(websiteLocales["te-IN"]).toBe("తెలుగు");
  expect(translateWebsiteCopy("Verification code", "te-IN")).toBe("ధృవీకరణ కోడ్");
  expect(translateWebsiteCopy("ధృవీకరణ కోడ్", "en-IN")).toBe("Verification code");
  expect(translateWebsiteCopy("Uncatalogued clinical value", "te-IN")).toBe(
    "Uncatalogued clinical value",
  );
  expect(
    translateWebsiteCopy(translateWebsiteCopy("Our Mission", "hi-IN"), "te-IN"),
  ).toBe("Our Mission");
  expect(translateWebsiteCopy("constructor", "te-IN")).toBe("constructor");
  const coverage = websiteCopyCoverage();
  expect(coverage["te-IN"].translated).toBeGreaterThan(10);
  expect(coverage["te-IN"].missing).toContain("Our Mission");
});
