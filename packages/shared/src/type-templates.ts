import { z } from "zod";
import { ContentTypeDef } from "./content-types.js";

export const TYPE_TEMPLATE_EXPORT_FORMAT = "paperboy-type-templates" as const;
export const TYPE_TEMPLATE_EXPORT_VERSION = 1 as const;

export const TypeTemplateExport = z.object({
  format: z.literal(TYPE_TEMPLATE_EXPORT_FORMAT),
  version: z.literal(TYPE_TEMPLATE_EXPORT_VERSION),
  exportedAt: z.string(),
  templates: z.array(ContentTypeDef),
});
export type TypeTemplateExport = z.infer<typeof TypeTemplateExport>;

export const FIELD_KEY_PATTERN = "^[a-zA-Z][a-zA-Z0-9_]*$";
const FIELD_KEY_HELP =
  'The key this answer is stored under, e.g. "email" or "companyName". Letters, digits and underscores; must start with a letter. Not shown to visitors and not translated.';
// Why: Migration 0039 writes the same text into existing Form types, so keep the two in step.
const FORM_NOTIFY_EMAIL_HELP =
  "Comma-separated addresses. With \"Send email from Paperboy\" on, Paperboy emails them on every new submission; the form.submitted webhook also carries them.";

const FIELD_BASE = [
  { name: "name", displayName: "Field key", type: "text", required: true, delivery: "public", validation: { pattern: FIELD_KEY_PATTERN, maxLength: 60 }, helpText: FIELD_KEY_HELP },
  { name: "label", displayName: "Label", type: "text", localized: true, required: true, delivery: "public", helpText: "The question, as the visitor reads it. Always shown — a placeholder is not a label." },
  { name: "helpText", displayName: "Help text", type: "text", localized: true, delivery: "public", helpText: "Optional hint shown under the field, e.g. an expected format." },
  { name: "required", displayName: "Required", type: "boolean", delivery: "public", helpText: "Visitors cannot submit without answering." },
] as const;

const PLACEHOLDER = [
  { name: "placeholder", displayName: "Placeholder", type: "text", localized: true, delivery: "public", helpText: "Faint example text inside the field. Never use it instead of a label." },
] as const;

const RULE_MESSAGE = [
  { name: "errorMessage", displayName: "Error message", type: "text", localized: true, delivery: "public", helpText: 'Shown when the answer is rejected. Say how to fix it, e.g. "Enter a phone number with country code".' },
] as const;

const TEXT_RULES = [
  ...PLACEHOLDER,
  { name: "minLength", displayName: "Minimum length", type: "number", delivery: "public", validation: { min: 1, max: 10000 }, helpText: "Fewest characters accepted." },
  { name: "maxLength", displayName: "Maximum length", type: "number", delivery: "public", validation: { min: 1, max: 10000 }, helpText: "Most characters accepted." },
  { name: "pattern", displayName: "Pattern", type: "text", delivery: "public", validation: { maxLength: 300 }, helpText: "Optional regular expression the answer must match, e.g. ^\\+?[0-9 ]{8,}$ for a phone number." },
  ...RULE_MESSAGE,
] as const;

const CHOICES = [
  {
    name: "choices", displayName: "Options", type: "markdown", localized: true, required: true, delivery: "public",
    helpText: 'One option per line. Write "value|Label" to store something different from what is shown, e.g. "support|I need help". A bare line is used as both.',
  },
] as const;

const TEASER_GROUP = [
  {
    name: "teaserTitle", displayName: "Teaser title", type: "text", localized: true, delivery: "public",
    group: "Teaser", helpText: "Used when this page is shown as a teaser. Falls back to the heading.",
  },
  {
    name: "teaserText", displayName: "Teaser text", type: "text", localized: true, delivery: "public",
    group: "Teaser", validation: { maxLength: 300 },
    helpText: "Text used for listings and teasers. If not set, the intro is used.",
  },
  {
    name: "teaserImage", displayName: "Teaser image", type: "image", delivery: "public",
    group: "Teaser", helpText: "Image used for listings. If not set, the main image is used.",
  },
] as const;

const EMAIL_PATTERN = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$";
const PHONE_PATTERN = "^\\+?[0-9][0-9 ()\\-]{3,19}$";

const PERSON_FIELDS = [
  { name: "image", displayName: "Portrait", type: "image", delivery: "public", helpText: "A portrait of the person." },
  { name: "firstName", displayName: "First name", type: "text", required: true, delivery: "public", helpText: "The person's first name." },
  { name: "lastName", displayName: "Last name", type: "text", required: true, delivery: "public", helpText: "The person's last name." },
  { name: "workTitle", displayName: "Work title", type: "text", localized: true, delivery: "public", helpText: "The person's work title, e.g. Press officer." },
  { name: "department", displayName: "Department", type: "text", localized: true, delivery: "public", helpText: "The person's department or area, e.g. Marketing." },
  { name: "email", displayName: "Email address", type: "text", delivery: "public", validation: { pattern: EMAIL_PATTERN }, helpText: "The person's email address." },
  { name: "phone", displayName: "Phone number", type: "text", delivery: "public", validation: { pattern: PHONE_PATTERN }, helpText: "The person's phone number." },
] as const;

const RAW_TEMPLATES = [
  {
    name: "StartPage",
    displayName: "Start page",
    kind: "page",
    description: "The site's front page, composed of blocks.",
    icon: "ph:house",
    schemaType: "WebPage",
    fields: [
      {
        name: "heading", displayName: "Heading", type: "text", localized: true, delivery: "public", seoRole: "title",
        helpText: "Optional visible heading. Many start pages are composed of blocks only.",
      },
      {
        name: "mainArea", displayName: "Main content area", type: "contentArea", localized: true, delivery: "public",
        helpText: "The start page is composed of blocks: hero, featured content, teaser lists…",
      },
    ],
  },
  {
    name: "SectionPage",
    displayName: "Section page",
    kind: "page",
    description: "A page that introduces a new section or area of the site.",
    icon: "ph:squares-four",
    schemaType: "WebPage",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, required: true, delivery: "public", seoRole: "title", helpText: "The visible page heading." },
      {
        name: "intro", displayName: "Intro", type: "text", localized: true, delivery: "public", seoRole: "description",
        validation: { maxLength: 300 }, helpText: "Should contain the most important elements of the page — but not the whole story.",
      },
      { name: "body", displayName: "Body", type: "richtext", localized: true, delivery: "public", helpText: "Body text is the main content of the page." },
      {
        name: "mainArea", displayName: "Main content area", type: "contentArea", localized: true, delivery: "public",
        helpText: "The section's composed content — heroes, teaser lists, link lists…",
      },
      ...TEASER_GROUP,
    ],
  },
  {
    name: "ArticlePage",
    displayName: "Article page",
    kind: "page",
    description: "A page for an article.",
    icon: "ph:article",
    schemaType: "Article",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, required: true, delivery: "public", seoRole: "title", helpText: "The article heading." },
      {
        name: "intro", displayName: "Intro", type: "text", localized: true, delivery: "public", seoRole: "description",
        validation: { maxLength: 300 }, helpText: "Should contain the most important elements of the story — but not the whole story.",
      },
      { name: "mainImage", displayName: "Main image", type: "image", delivery: "public", seoRole: "image", helpText: "The main image for the article." },
      { name: "imageCaption", displayName: "Image caption", type: "text", localized: true, delivery: "public", helpText: "Optional caption shown with the main image." },
      {
        name: "publishDate", displayName: "Publish date", type: "datetime", delivery: "public", seoRole: "datePublished",
        helpText: "Shown on the page, used for sorting lists and for structured data.",
      },
      { name: "author", displayName: "Author", type: "text", delivery: "public", seoRole: "author", helpText: "The author's name, shown on the page and in structured data." },
      { name: "body", displayName: "Body", type: "richtext", localized: true, delivery: "public", helpText: "Body text is the main content of the article." },
      {
        name: "mainArea", displayName: "Content area", type: "contentArea", localized: true, delivery: "public",
        helpText: "Blocks below the body — quotes, images, accordions, video…",
      },
      ...TEASER_GROUP,
    ],
  },
  {
    name: "ArticleListPage",
    displayName: "Article list page",
    kind: "page",
    description: "A page which lists its child articles.",
    icon: "ph:list-dashes",
    schemaType: "CollectionPage",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, required: true, delivery: "public", seoRole: "title", helpText: "The visible page heading." },
      {
        name: "intro", displayName: "Intro", type: "text", localized: true, delivery: "public", seoRole: "description",
        validation: { maxLength: 300 }, helpText: "Optional introduction shown above the list.",
      },
      {
        name: "listedType", displayName: "Listed content type", type: "select", required: true, delivery: "public",
        optionsFromContentTypes: true, options: [{ value: "ArticlePage", label: "Article page" }],
        helpText: "Children of this page with this type are listed (newest first). Must be an installed content type.",
      },
      {
        name: "pageSize", displayName: "Items per page", type: "number", delivery: "public",
        validation: { min: 1, max: 500 }, helpText: "The maximum number of items to show on each page (default 15).",
      },
      ...TEASER_GROUP,
    ],
  },
  {
    name: "FaqPage",
    displayName: "FAQ page",
    kind: "page",
    description: "A page with a list of frequently asked questions, grouped by topic.",
    icon: "ph:question",
    schemaType: "FAQPage",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, required: true, delivery: "public", seoRole: "title", helpText: "The visible page heading." },
      {
        name: "intro", displayName: "Intro", type: "text", localized: true, delivery: "public", seoRole: "description",
        validation: { maxLength: 300 }, helpText: "Optional introduction shown above the questions.",
      },
      {
        name: "topics", displayName: "FAQ topics", type: "contentArea", localized: true, delivery: "public",
        allowedBlocks: ["FaqTopicBlock"], schemaProp: "mainEntity",
        helpText: "A tip is to split your FAQ into several topics. Many FAQs start off with a “general” topic.",
      },
      ...TEASER_GROUP,
    ],
  },
  {
    name: "PersonPage",
    displayName: "Person page",
    kind: "page",
    description: "A page with person description and contact details.",
    icon: "ph:user",
    schemaType: "ProfilePage",
    fields: [
      ...PERSON_FIELDS,
      { name: "bio", displayName: "Biography", type: "richtext", localized: true, delivery: "public", helpText: "Body text about the person." },
    ],
  },

  {
    name: "HeroBlock",
    displayName: "Hero",
    kind: "block",
    description: "Block with a large image, heading, text and links.",
    icon: "ph:presentation",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, required: true, delivery: "public", helpText: "The heading should be short and descriptive." },
      { name: "subtitle", displayName: "Subtitle", type: "text", localized: true, delivery: "public", helpText: "Whenever you would like a subtitle, enter it here." },
      { name: "image", displayName: "Main image", type: "image", delivery: "public", helpText: "The main image for the hero." },
      { name: "primaryLink", displayName: "Primary link", type: "link", localized: true, delivery: "public", helpText: "The hero's main call to action." },
      { name: "secondaryLink", displayName: "Secondary link", type: "link", localized: true, delivery: "public", helpText: "Optional second link." },
    ],
  },
  {
    name: "ImageBlock",
    displayName: "Image",
    kind: "block",
    description: "An image with a caption.",
    icon: "ph:image",
    fields: [
      { name: "image", displayName: "Image", type: "image", required: true, delivery: "public", helpText: "The image to display." },
      {
        name: "caption", displayName: "Caption", type: "text", localized: true, delivery: "public",
        helpText: "Caption shown with the image. Not the alt text — alt text is set on the asset in the media library.",
      },
    ],
  },
  {
    name: "TextBlock",
    displayName: "Text",
    kind: "block",
    description: "Block with rich text.",
    icon: "ph:text-align-left",
    fields: [
      { name: "body", displayName: "Body", type: "richtext", localized: true, required: true, delivery: "public", helpText: "Body text is the main content of the block." },
    ],
  },
  {
    name: "QuoteBlock",
    displayName: "Quote",
    kind: "block",
    description: "Block to display a quote and its source.",
    icon: "ph:quotes",
    fields: [
      { name: "quote", displayName: "Quote", type: "text", localized: true, required: true, delivery: "public", validation: { maxLength: 500 }, helpText: "Quote text." },
      { name: "source", displayName: "Source", type: "text", localized: true, required: true, delivery: "public", helpText: "Quote source, e.g. a person, character, or an organization." },
      { name: "image", displayName: "Image", type: "image", delivery: "public", helpText: "Image related to the quote source." },
    ],
  },
  {
    name: "AccordionBlock",
    displayName: "Accordion list",
    kind: "block",
    description: "Block with heading, text and a list of expandable items.",
    icon: "ph:rows",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, delivery: "public", helpText: "The heading should be short and descriptive." },
      { name: "text", displayName: "Text", type: "richtext", localized: true, delivery: "public", helpText: "Optional text area with information about the content." },
      {
        name: "items", displayName: "Items", type: "contentArea", localized: true, delivery: "public",
        allowedBlocks: ["AccordionItemBlock"], helpText: "The expandable items.",
      },
    ],
  },
  {
    name: "AccordionItemBlock",
    displayName: "Accordion item",
    kind: "block",
    nestedOnly: true,
    description: "Heading and expandable content to use in an accordion list.",
    icon: "ph:caret-circle-down",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, required: true, delivery: "public", helpText: "Heading of the item — what the visitor clicks." },
      { name: "body", displayName: "Expandable content", type: "richtext", localized: true, required: true, delivery: "public", helpText: "Content that folds out when clicking the heading." },
      { name: "expanded", displayName: "Show as expanded", type: "boolean", delivery: "public", helpText: "Show this item as expanded by default." },
    ],
  },
  {
    name: "FaqTopicBlock",
    displayName: "FAQ topic",
    kind: "block",
    description: "A topic grouping questions that address the same subject.",
    icon: "ph:folder",
    fields: [
      {
        name: "topic", displayName: "Topic", type: "text", localized: true, delivery: "public",
        helpText: "It is considered good practice to divide a FAQ into topics. Many FAQs start off with a “general” topic.",
      },
      {
        name: "questions", displayName: "Questions and answers", type: "contentArea", localized: true, delivery: "public",
        allowedBlocks: ["QuestionBlock"], helpText: "All questions and answers for the topic. Sorting can be changed afterwards.",
      },
    ],
  },
  {
    name: "QuestionBlock",
    displayName: "Question with answer",
    kind: "block",
    nestedOnly: true,
    description: "The question should be short, but the answer can be longer and more descriptive.",
    icon: "ph:chat-circle-text",
    schemaType: "Question",
    fields: [
      { name: "question", displayName: "Question", type: "text", localized: true, required: true, delivery: "public", schemaProp: "name", helpText: "The question, as a visitor would ask it." },
      { name: "answer", displayName: "Answer", type: "richtext", localized: true, required: true, delivery: "public", schemaProp: "acceptedAnswer.text", helpText: "The answer to the question." },
    ],
  },
  {
    name: "FaqBlock",
    displayName: "FAQ list",
    kind: "block",
    description: "Questions and answers as a section on any page — delivered as FAQPage JSON-LD.",
    icon: "ph:question",
    schemaType: "FAQPage",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, delivery: "public", helpText: "E.g. “Frequently asked questions”." },
      { name: "text", displayName: "Text", type: "richtext", localized: true, delivery: "public", helpText: "Optional introduction above the questions." },
      {
        name: "questions", displayName: "Questions and answers", type: "contentArea", localized: true, delivery: "public",
        allowedBlocks: ["QuestionBlock"], schemaProp: "mainEntity", helpText: "One block per question, in the order they should appear.",
      },
    ],
  },
  {
    name: "PersonBlock",
    displayName: "Person",
    kind: "block",
    description: "Block with person description and contact details.",
    icon: "ph:identification-card",
    fields: [...PERSON_FIELDS],
  },
  {
    name: "BannerBlock",
    displayName: "Banner",
    kind: "block",
    description: "Block with optional heading, text, link and background image.",
    icon: "ph:flag",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, delivery: "public", helpText: "The heading should be short and descriptive." },
      { name: "text", displayName: "Text", type: "text", localized: true, delivery: "public", validation: { maxLength: 300 }, helpText: "Text for the banner." },
      { name: "link", displayName: "Link", type: "link", localized: true, delivery: "public", helpText: "Where the banner leads. The whole banner is clickable." },
      { name: "backgroundImage", displayName: "Background image", type: "image", delivery: "public", helpText: "An image displayed as background." },
    ],
  },
  {
    name: "LinkListBlock",
    displayName: "Link list",
    kind: "block",
    description: "Block with links and an optional heading.",
    icon: "ph:link",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, delivery: "public", helpText: "The heading should be short and descriptive." },
      {
        name: "links", displayName: "Links", type: "contentArea", localized: true, required: true, delivery: "public",
        allowedBlocks: ["LinkItemBlock"], helpText: "The links to show.",
      },
    ],
  },
  {
    name: "LinkItemBlock",
    displayName: "Link item",
    kind: "block",
    nestedOnly: true,
    description: "A single link — used in link lists and menus.",
    icon: "ph:arrow-square-out",
    fields: [
      { name: "link", displayName: "Link", type: "link", localized: true, required: true, delivery: "public", helpText: "The link, with its visible text." },
    ],
  },
  {
    name: "TeaserListBlock",
    displayName: "Teaser list",
    kind: "block",
    description: "Block that lists hand-picked pages as teasers, with an optional heading and intro.",
    icon: "ph:cards",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, delivery: "public", helpText: "The heading should be short and descriptive." },
      {
        name: "intro", displayName: "Intro", type: "text", localized: true, delivery: "public",
        validation: { maxLength: 300 }, helpText: "Optional summary introduction of the teaser list.",
      },
      {
        name: "teasers", displayName: "Teasers", type: "contentArea", localized: true, delivery: "public",
        helpText: "Select or drag pages here (from the content tree) — each is shown as a teaser linking to that page.",
      },
      { name: "moreLink", displayName: "Link", type: "link", localized: true, delivery: "public", helpText: "Link to a page with more content related to the teaser list." },
    ],
  },
  {
    name: "VideoBlock",
    displayName: "Video (embed)",
    kind: "block",
    description: "Block for presentation of hosted video such as YouTube or Vimeo.",
    icon: "ph:video-camera",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, delivery: "public", helpText: "The heading should be short and descriptive." },
      {
        name: "embedUrl", displayName: "Embed URL", type: "text", required: true, delivery: "public",
        validation: { pattern: "^https://" },
        helpText: "e.g. https://www.youtube.com/embed/EdTpqkEjYWE or https://player.vimeo.com/video/639017749",
      },
      { name: "poster", displayName: "Poster", type: "image", delivery: "public", helpText: "Optional poster image shown before playback." },
    ],
  },

  {
    name: "HeaderSettings",
    displayName: "Header settings",
    kind: "global",
    description: "Site-wide header content: logo and main menu.",
    icon: "ph:layout",
    fields: [
      { name: "logo", displayName: "Logo", type: "image", delivery: "public", helpText: "The site logo." },
      {
        name: "menuLinks", displayName: "Menu", type: "contentArea", localized: true, delivery: "public",
        allowedBlocks: ["LinkItemBlock"], helpText: "The main menu links.",
      },
    ],
  },
  {
    name: "FooterSettings",
    displayName: "Footer settings",
    kind: "global",
    description: "Site-wide footer content: links and text.",
    icon: "ph:layout",
    fields: [
      {
        name: "links", displayName: "Links", type: "contentArea", localized: true, delivery: "public",
        allowedBlocks: ["LinkItemBlock"],
        helpText: "A collection of links that might be relevant to users who have scrolled to the bottom of the page.",
      },
      { name: "footerText", displayName: "Footer text", type: "richtext", localized: true, delivery: "public", helpText: "Rich text area for additional information in the footer." },
    ],
  },
  {
    name: "Form",
    displayName: "Form",
    kind: "block",
    description: "A form visitors can fill in. Add one block per field; submissions are stored in the CMS.",
    icon: "ph:list-checks",
    fields: [
      { name: "title", displayName: "Title", type: "text", localized: true, required: true, delivery: "public", helpText: "Heading shown above the form." },
      { name: "intro", displayName: "Intro", type: "richtext", localized: true, delivery: "public", helpText: "Optional text above the first field — say what happens with the answers." },
      {
        name: "fields", displayName: "Fields", type: "contentArea", localized: true, delivery: "public",
        allowedBlocks: [
          "FormTextField", "FormEmailField", "FormTextareaField", "FormNumberField",
          "FormDateField", "FormSelectField", "FormCheckboxField", "FormRadioField",
          "FormConsentField", "FormStaticText",
        ],
        helpText: "One block per question, in the order visitors see them.",
      },
      { name: "submitLabel", displayName: "Submit button label", type: "text", localized: true, delivery: "public", helpText: 'What the button says, e.g. "Send message".' },
      {
        name: "confirmation", displayName: "After submitting", type: "select", delivery: "public", group: "After submitting",
        options: [{ value: "message", label: "Show a message" }, { value: "redirect", label: "Go to a page" }],
        helpText: "What the visitor sees once the form is sent.",
      },
      { name: "confirmationText", displayName: "Confirmation message", type: "richtext", localized: true, delivery: "public", group: "After submitting", helpText: "Shown in place of the form after a successful submission." },
      { name: "redirectTo", displayName: "Redirect to", type: "link", localized: true, delivery: "public", group: "After submitting", helpText: "Where to send the visitor instead of showing a message." },
      {
        name: "spamProtection", displayName: "Spam protection", type: "select", delivery: "public", group: "Protection & privacy",
        options: [
          { value: "heuristics", label: "Hidden field + timing (invisible)" },
          { value: "heuristics+turnstile", label: "Hidden field + timing + Turnstile challenge" },
        ],
        helpText: "Timing and hidden-field checks are always on and invisible. Turnstile adds a visible challenge for forms that attract bots.",
      },
      {
        name: "notifyWebhooks", displayName: "Send to integrations", type: "boolean", delivery: "private", group: "Protection & privacy",
        helpText: "Fire the form.submitted webhook so integrations (email, Slack, CRM) can pick the submission up.",
      },
      {
        name: "retentionDays", displayName: "Delete submissions after (days)", type: "number", delivery: "private", group: "Protection & privacy",
        validation: { min: 1, max: 3650 },
        helpText: "Submissions are deleted automatically once this many days old. Empty uses the instance default. Keeping personal data no longer than necessary is a GDPR requirement.",
      },
      {
        name: "captureMetadata", displayName: "Store IP address and browser", type: "boolean", delivery: "private", group: "Protection & privacy",
        helpText: "Off by default. An IP address is personal data — only turn this on if you need it to investigate abuse.",
      },
      { name: "notifyEmail", displayName: "Notification recipients", type: "text", delivery: "private", group: "Protection & privacy", helpText: FORM_NOTIFY_EMAIL_HELP },
      // Why: Older forms have no value here and stay off, because the form.submitted webhook may already email them.
      {
        name: "notifyByEmail", displayName: "Send email from Paperboy", type: "boolean", delivery: "private", group: "Protection & privacy", defaultValue: true,
        helpText: "Email the notification recipients on every new submission. Turn off if an integration already emails them from the webhook.",
      },
    ],
  },
  {
    name: "FormTextField",
    displayName: "Text field",
    kind: "block",
    nestedOnly: true,
    description: "A single-line answer.",
    icon: "ph:text-t",
    fields: [...FIELD_BASE, ...TEXT_RULES],
  },
  {
    name: "FormEmailField",
    displayName: "Email field",
    kind: "block",
    nestedOnly: true,
    description: "An email address, validated as one.",
    icon: "ph:at",
    fields: [...FIELD_BASE, ...PLACEHOLDER],
  },
  {
    name: "FormTextareaField",
    displayName: "Long answer",
    kind: "block",
    nestedOnly: true,
    description: "A multi-line answer.",
    icon: "ph:text-align-left",
    fields: [...FIELD_BASE, ...TEXT_RULES, { name: "rows", displayName: "Visible rows", type: "number", delivery: "public", validation: { min: 2, max: 30 }, helpText: "How tall the box is. Default 5." }],
  },
  {
    name: "FormNumberField",
    displayName: "Number field",
    kind: "block",
    nestedOnly: true,
    description: "A numeric answer.",
    icon: "ph:hash",
    fields: [
      ...FIELD_BASE,
      { name: "min", displayName: "Minimum", type: "number", delivery: "public", helpText: "Smallest accepted number." },
      { name: "max", displayName: "Maximum", type: "number", delivery: "public", helpText: "Largest accepted number." },
      ...RULE_MESSAGE,
    ],
  },
  {
    name: "FormDateField",
    displayName: "Date field",
    kind: "block",
    nestedOnly: true,
    description: "A date answer.",
    icon: "ph:calendar-blank",
    fields: [...FIELD_BASE, ...RULE_MESSAGE],
  },
  {
    name: "FormSelectField",
    displayName: "Dropdown",
    kind: "block",
    nestedOnly: true,
    description: "Choose one option from a list.",
    icon: "ph:caret-circle-down",
    fields: [...FIELD_BASE, ...CHOICES, ...RULE_MESSAGE],
  },
  {
    name: "FormRadioField",
    displayName: "Choose one",
    kind: "block",
    nestedOnly: true,
    description: "Radio buttons — one answer from a few visible options.",
    icon: "ph:radio-button",
    fields: [...FIELD_BASE, ...CHOICES, ...RULE_MESSAGE],
  },
  {
    name: "FormCheckboxField",
    displayName: "Checkbox",
    kind: "block",
    nestedOnly: true,
    description: "A single yes/no checkbox.",
    icon: "ph:check-square",
    fields: [...FIELD_BASE, ...RULE_MESSAGE],
  },
  {
    name: "FormConsentField",
    displayName: "Consent checkbox",
    kind: "block",
    nestedOnly: true,
    description: "A consent checkbox. The wording shown is stored with the answer, so the consent can be evidenced later.",
    icon: "ph:shield-check",
    fields: [
      { name: "name", displayName: "Field key", type: "text", required: true, delivery: "public", validation: { pattern: FIELD_KEY_PATTERN, maxLength: 60 }, helpText: FIELD_KEY_HELP },
      { name: "label", displayName: "Consent wording", type: "text", localized: true, required: true, delivery: "public", helpText: 'Exactly what the visitor agrees to, e.g. "I agree that my message may be stored so you can reply."' },
      { name: "helpText", displayName: "Help text", type: "text", localized: true, delivery: "public", helpText: "Shown under the checkbox — link your privacy policy here." },
      ...RULE_MESSAGE,
    ],
  },
  {
    name: "FormStaticText",
    displayName: "Explanatory text",
    kind: "block",
    nestedOnly: true,
    description: "Text between fields. Collects no answer.",
    icon: "ph:paragraph",
    fields: [
      { name: "heading", displayName: "Heading", type: "text", localized: true, delivery: "public", helpText: "Optional small heading, e.g. to start a new section of the form." },
      { name: "text", displayName: "Text", type: "richtext", localized: true, delivery: "public", helpText: "The text to show." },
    ],
  },
] as const;

export const BUILTIN_TYPE_TEMPLATES: readonly ContentTypeDef[] = RAW_TEMPLATES.map((t) => ContentTypeDef.parse(t));

export const BUILTIN_TYPE_TEMPLATE_NAMES: ReadonlySet<string> = new Set(BUILTIN_TYPE_TEMPLATES.map((t) => t.name));
