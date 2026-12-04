export interface KnowledgeArticle {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly keywords: readonly string[];
}

export const KNOWLEDGE: readonly KnowledgeArticle[] = Object.freeze([
  { id: "kb-password", title: "Reset a password", body: "Use the Forgot password link on the sign-in screen. The reset link expires after 30 minutes.", keywords: ["password", "login", "reset", "sign in"] },
  { id: "kb-refund", title: "Refund timing", body: "Approved refunds return to the original payment method within five to ten business days.", keywords: ["refund", "money", "return", "payment"] },
  { id: "kb-card", title: "Declined card", body: "Verify the billing address and available funds, then retry once. If it fails again, contact the card issuer before opening a support ticket.", keywords: ["card", "declined", "payment", "failed"] },
  { id: "kb-shipping", title: "Shipment tracking", body: "Tracking appears in Order history after the carrier accepts the parcel, usually within one business day after dispatch.", keywords: ["shipping", "tracking", "parcel", "order"] },
  { id: "kb-account", title: "Update account details", body: "Email and display name can be updated from Account settings. A phone-number change requires a new verification code.", keywords: ["account", "email", "phone", "profile"] },
]);
