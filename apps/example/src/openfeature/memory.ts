export const flags = {
  "new-checkout": {
    disabled: false,
    variants: { on: true, off: false },
    defaultVariant: "off",
    contextEvaluator: (context: Record<string, unknown>) =>
      context["plan"] === "pro" ? "on" : "off",
  },
} as const;
