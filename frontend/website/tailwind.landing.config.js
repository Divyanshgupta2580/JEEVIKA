import workspace from "./tailwind.config.js";

export default {
  ...workspace,
  content: {
    relative: true,
    files: [
      "./index.html",
      "./erp.html",
      "./src/components/JeevikaLoading.tsx",
      "./src/components/WebsiteLanguageSelect.tsx",
      "./src/components/WorkspaceErrorBoundary.tsx",
      "./src/components/landing-public/**/*.tsx",
      "./src/components/layout/PublicLayout.tsx",
    ],
  },
};
