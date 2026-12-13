export const ASK_QUESTION_SCHEMA: Record<string, unknown> = {
  type: "function",
  function: {
    name: "ask_question",
    description:
      "Ask the user a clarifying question with 2 to 5 structured options before making assumptions or edits.",
    parameters: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: "The clarifying question to present to the user.",
        },
        options: {
          type: "array",
          items: { type: "string" },
          minItems: 2,
          maxItems: 5,
          description: "Between 2 and 5 concise choices for the user.",
        },
        allowCustomInput: {
          type: "boolean",
          default: true,
          description: "Whether the user can enter a custom free-text response.",
        },
      },
      required: ["question", "options"],
    },
  },
};

export interface AskQuestionRequest {
  question: string;
  options: string[];
  allowCustomInput: boolean;
}

export interface AskQuestionResult {
  question: string;
  answer: string;
  selectedIndex: number | null;
  isCustom: boolean;
  nonInteractiveDefault: boolean;
}

export type AskQuestionCallback = (
  request: AskQuestionRequest
) =>
  | string
  | { answer: string; selectedIndex?: number | null; isCustom?: boolean }
  | Promise<
      string | { answer: string; selectedIndex?: number | null; isCustom?: boolean }
    >;

export async function executeAskQuestion(
  args: Record<string, unknown>,
  callback: AskQuestionCallback | null = null
): Promise<AskQuestionResult> {
  const question = typeof args.question === "string" ? args.question.trim() : "";
  if (!question) {
    throw new Error("Invalid arguments for ask_question: 'question' must be a non-empty string.");
  }

  const rawOptions = args.options;
  if (!Array.isArray(rawOptions)) {
    throw new Error("Invalid arguments for ask_question: 'options' must be an array of 2-5 strings.");
  }
  const options = rawOptions
    .map((item) => String(item).trim())
    .filter((item) => item.length > 0);
  if (options.length < 2 || options.length > 5) {
    throw new Error(
      `Invalid arguments for ask_question: 'options' must contain between 2 and 5 choices (got ${options.length}).`
    );
  }

  const allowCustomInput =
    typeof args.allowCustomInput === "boolean" ? args.allowCustomInput : true;

  if (!callback) {
    return {
      question,
      answer: options[0],
      selectedIndex: 0,
      isCustom: false,
      nonInteractiveDefault: true,
    };
  }

  const rawReply = await callback({ question, options, allowCustomInput });
  if (typeof rawReply === "string") {
    const trimmed = rawReply.trim();
    const matchedIdx = options.findIndex(
      (opt) => opt.toLowerCase() === trimmed.toLowerCase()
    );
    if (!allowCustomInput && matchedIdx === -1) {
      throw new Error(
        `Custom input is disabled for this question; answer must match one of: ${options.join(", ")}.`
      );
    }
    return {
      question,
      answer: trimmed,
      selectedIndex: matchedIdx >= 0 ? matchedIdx : null,
      isCustom: matchedIdx === -1,
      nonInteractiveDefault: false,
    };
  }

  const answer = String(rawReply.answer ?? "").trim();
  if (!answer) {
    throw new Error("User response to ask_question was empty.");
  }
  const matchedIdx =
    rawReply.selectedIndex !== undefined
      ? rawReply.selectedIndex
      : options.findIndex((opt) => opt.toLowerCase() === answer.toLowerCase());
  const isCustom =
    rawReply.isCustom !== undefined ? rawReply.isCustom : matchedIdx === -1;

  if (!allowCustomInput && isCustom) {
    throw new Error(
      `Custom input is disabled for this question; answer must match one of: ${options.join(", ")}.`
    );
  }

  return {
    question,
    answer,
    selectedIndex: matchedIdx !== null && matchedIdx >= 0 ? matchedIdx : null,
    isCustom,
    nonInteractiveDefault: false,
  };
}
