// What a report can say is wrong with a link (D41, D73): the codes the API takes, and the words the report
// page and the operator's email show, in the page's order. The reports table lists the codes too (0009).
export const REASONS = {
  phishing: "Phishing or a scam",
  malware: "Malware",
  harassment: "Harassment or threats",
  violence: "Violence or extremism",
  "private-images": "Private images shared without consent",
  "child-abuse": "Child sexual abuse",
  copyright: "Copyright",
  other: "Something else",
} as const;

export type Reason = keyof typeof REASONS;

/** The reason whose email is urgent, and holds a notice for the police. */
export const CHILD_ABUSE: Reason = "child-abuse";

export const isReason = (value: unknown): value is Reason =>
  typeof value === "string" && Object.hasOwn(REASONS, value);
