import { z } from "zod";
import { approvedPruneModelSchema } from "../../packages/shared/prune-clinical";

const requestSchema = z.object({
  model: approvedPruneModelSchema,
  messages: z.tuple([z.object({ content: z.string() }), z.object({ content: z.string() })]),
});
const inputSchema = z.object({
  capability: z.enum(["translate-symptoms", "translate-note", "draft-soap", "explain-recovery"]),
  source: z.string(),
  targetLanguage: z.string().optional(),
});

export const syntheticPruneFixture = {
  async fetch(request: Request) {
    if (request.signal.aborted || request.headers.get("X-Prune-Cache") !== "off")
      return new Response(null, { status: 400 });
    const parsedRequest = requestSchema.parse(await request.json());
    const messages = parsedRequest.messages;
    const input = inputSchema.parse(JSON.parse(messages[1].content));
    if (!["Synthetic routine visit", "Synthetic signed clinical note.", "Synthetic directions"].includes(input.source))
      return new Response(null, { status: 422 });
    if (input.capability !== "draft-soap" && input.targetLanguage !== "Hindi" &&
        !(input.capability === "explain-recovery" && input.targetLanguage === "English"))
      return new Response(null, { status: 422 });
    const content = input.capability === "draft-soap"
      ? { subjective: ["intake"], objective: [], assessment: [], plan: [] }
      : { translation: input.capability === "translate-symptoms" ? "परीक्षण के लिए नियमित मुलाक़ात" :
        input.capability === "explain-recovery" ? (input.targetLanguage === "English" ?
          "Synthetic recovery explanation for reviewed instructions." : "परीक्षण के निर्देश") : "परीक्षण के लिए हस्ताक्षरित नैदानिक टिप्पणी।" };
    return Response.json({
      model: parsedRequest.model,
      choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 24, completion_tokens: 18, total_tokens: 42 },
    });
  },
};
