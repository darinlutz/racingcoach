// The Privacy Policy (/privacy), Terms of Service (/terms) and Cookie Policy (/cookies), rendered by
// src/components/LegalDocument.tsx. English only: a legal text shouldn't change meaning in translation, so the other
// languages show a notice (legal.englishOnly) above it. When the Privacy Policy's or Terms' wording changes, change
// its effective date and its version in src/lib/policyVersions.ts together; for the Cookie Policy, its effective date
// and COOKIE_POLICY_VERSION in src/lib/cookieConsent.ts (it isn't something users accept, so it isn't in
// policyVersions.ts). Imports only plain .ts files, so Node runs it directly (scripts/exportLegal.mjs).
import { COOKIE_POLICY_VERSION, DEFAULT_CONSENT_REVIEW_DAYS } from './cookieConsent.ts';
import { COOKIE_INVENTORY, type InventoryItem } from './cookieInventory.ts';

const measurementDisclosure = 'With Analytics enabled, we measure page views, campaign results, signups, product use and purchases with Google Analytics. We associate visits and referring sites with your account when you sign in. Google receives browser and session identifiers, general page categories and conversion details such as transaction identifiers, currency and value. With Marketing also enabled, we use ad click identifiers and Google Ads to measure signups and purchases from ads. We disable ad personalization. Google receives network and device information, including your IP address, when your browser connects.';

// A paragraph, a bold paragraph, a bulleted list, a subheading, contact lines with links, a table, or a button that
// opens Cookie Settings (a plain sentence pointing to the footer where there's no page to open it on)
export type LegalBlock =
  | string
  | { strong: string }
  | { list: string[] }
  | { subheading: string; id?: string }
  | { contact: { label?: string; text: string; href?: string }[] }
  | { table: { caption: string; headers: string[]; rows: string[][] } }
  | { cookieSettings: string };

// id, when given, is the section's anchor (e.g. /privacy#lap-telemetry-retention); a subheading can have one too
// (/privacy#ai-memory)
export type LegalSection = { heading: string; id?: string; blocks: LegalBlock[] };

export type LegalDocumentContent = {
  title: string;
  effectiveDate: string;
  intro: LegalBlock[];
  sections: LegalSection[];
};

const SUPPORT_EMAIL = 'support@racingcoach.app';
const BUSINESS_OPERATOR = 'Clarivex, LLC';

export const privacyPolicy: LegalDocumentContent = {
  title: 'RacingCoach.app Privacy Policy',
  effectiveDate: 'December 29, 2026',
  intro: [
    'RacingCoach.app ("RacingCoach," "we," "our," or "us") respects your privacy and is committed to protecting your personal information.',
    'This Privacy Policy explains how we collect, use, store, share, and protect information when you use our website, applications, telemetry collection software, coaching features, Discord integrations, and related services (collectively, the "Services").',
    'By using RacingCoach, you acknowledge the data practices described in this Privacy Policy.',
  ],
  sections: [
    {
      heading: '1. Information We Collect',
      blocks: [
        { subheading: 'Account Information' },
        'When you register or use RacingCoach, we may collect:',
        {
          list: [
            'Your name, username, and email address.',
            'Account identifiers and authentication information.',
            'Language preferences and application settings.',
            'Subscription status, billing history, and account preferences.',
            'Connected third-party account identifiers.',
          ],
        },
        { subheading: 'Racing and Telemetry Data' },
        'RacingCoach processes sim-racing data to deliver performance analysis and personalized coaching.',
        'Depending on the features you use, this information may include:',
        {
          list: [
            'Lap times, sector times, and race results.',
            'Vehicle speed, throttle, brake, steering, and gear inputs.',
            'Vehicle dynamics, acceleration, and rotation measurements.',
            'Track, vehicle, session, and racing conditions.',
            'Driver performance metrics and comparisons.',
            'Historical racing results and performance trends.',
            'Data imported from telemetry files, supported simulators, and connected services.',
          ],
        },
        'Some telemetry may be collected in real time through locally installed RacingCoach software and transmitted to our servers for processing, storage, and analysis.',
        { subheading: 'Coaching Data' },
        'When you use coaching features, we may process:',
        {
          list: [
            'Your racing telemetry and performance history.',
            'Questions and messages submitted to the coach.',
            'Coaching recommendations and analysis results.',
            'Driver preferences, goals, and coaching settings.',
            'Relevant session and vehicle information.',
          ],
        },
        'We may use third-party service providers to process this information and generate coaching responses.',
        { subheading: 'AI Memory (Optional)', id: 'ai-memory' },
        'AI Memory is off unless you turn it on in My Settings. While it is on, the AI features may remember things you tell them, such as your goals, the cars and tracks you are working on, and how you like to be coached, so that later answers can use them. Each memory is a short piece of text, with its category, how important and how certain it is, its version history, and when it was used.',
        {
          list: [
            'Your memories are kept in your own memory space and are used only in answers to you. They are never shown to or used for other users.',
            'Memories are proposed automatically from what you write to the AI features. A RacingCoach administrator may review a proposed memory before it is used, and text that looks like a password, key, or other secret is never saved.',
            'Memories are stored in our database and processed by AI models that run on a computer operated by RacingCoach (see Section 5), which also keeps a copy of them for searching that is deleted with each memory. Only if we turn it on, one of the AI providers listed in Section 5 may process them instead.',
            'You can turn AI Memory off at any time in My Settings. It stops immediately, and everything it remembered about you is permanently deleted. You can also download your memories from My Settings > Privacy & Data Rights, and deleting your account deletes them.',
          ],
        },
        { subheading: 'Technical and Usage Information' },
        'We may automatically collect information such as IP addresses, browser type, operating system, device information, application version, feature usage, diagnostic information, error logs, and security events.',
        'Only if you accept analytics cookies, our website also keeps its own activity log of the pages you view and the links and buttons you click, with your IP address, browser user agent, screen size, and language, and your account when you are signed in. It never records what you type into forms. See our Cookie Policy for details.',
        { subheading: 'Voice Recordings' },
        'If you use Driver Radio, the RacingCoach collector records your microphone only while you hold the radio button you chose. If you watch a driver on Live Racing and use Hold to Talk, your browser records your microphone only while you hold the button. Recordings are sent to OpenAI to be turned into text. Driver Radio text, and Hold to Talk recordings for the driver to hear, are kept only in our server’s memory for up to five minutes and are not stored in our database.',
        { subheading: 'Live Racing' },
        'While the RacingCoach collector runs, it sends your car’s live position, inputs, lap times and session details to our servers, together with what the simulator shows about the session: the names, car numbers, cars, ratings, licenses and countries of the other drivers in it, and the weather. This live data is kept only in our server’s memory, for up to five minutes after the last update, and is shown on Live Racing to the people who may watch you (see Section 5).',
        { subheading: 'Cookie Choices' },
        'When you make a choice in our cookie banner or Cookie Settings, we keep a record of it: a random identifier for your browser, your account if you are signed in, the date and time, the choices you made, the versions of the notice and Cookie Policy you were shown, and your region when it is known. We do not store your IP address or browser details with it.',
        { subheading: 'Payment Information' },
        'Subscription payments may be handled by third-party payment processors. We may receive transaction identifiers, payment status, subscription details, and limited billing information.',
        'We do not intentionally collect or store complete payment card numbers or card security codes on RacingCoach servers.',
      ],
    },
    {
      heading: '2. How We Use Your Information',
      blocks: [
        'We use collected information to:',
        {
          list: [
            'Provide and maintain RacingCoach services.',
            'Analyze racing telemetry and driving performance.',
            'Generate personalized coaching recommendations.',
            'Deliver real-time coaching, alerts, and visual overlays.',
            'Display racing history, analytics, and progress reports.',
            'Authenticate users and manage subscriptions.',
            'Support authorized third-party integrations.',
            'Diagnose technical problems and improve reliability.',
            'Detect fraud, misuse, and unauthorized access.',
            'Communicate service updates and important account information.',
            'Comply with applicable legal obligations.',
          ],
        },
        'We may analyze aggregated or de-identified information to understand service performance and improve our products, provided that the information is handled in accordance with applicable law.',
        { subheading: 'Legal Bases for Processing' },
        'Where the GDPR, the UK GDPR, or similar laws apply, we rely on the following legal bases. Consent is not the basis for most of our processing; it applies only where stated below.',
        {
          list: [
            'Performance of a contract: to create and run your account, record, store, and analyze your laps and telemetry, provide coaching and the other features you use, process subscriptions, and respond to your support requests.',
            'Legitimate interests: to keep the Services secure, prevent fraud and misuse, limit abuse of AI features, diagnose problems through security and collector logs, use the strictly necessary cookies the website needs, and improve the Services using aggregated information. You may object to processing based on legitimate interests.',
            'Consent: for optional cookies and our website activity log (see Section 10 and our Cookie Policy), and for AI Memory (see AI Memory in Section 1). You can withdraw consent at any time, in Cookie Settings or, for AI Memory, in My Settings, without affecting processing that took place before you withdrew it.',
            'Legal obligations: to keep billing and tax records, respond to lawful requests, and keep records showing the cookie choices you made.',
          ],
        },
      ],
    },
    {
      heading: '3. Third-Party Integrations',
      blocks: [
        'RacingCoach may integrate with services including iRacing, Discord, authentication providers, and payment processors.',
        'When you connect an external account, we may access and process information that you authorize and that the provider makes available under its applicable permissions and terms.',
        'You can disconnect supported integrations through available account settings or the third-party provider.',
        'Disconnecting an integration does not necessarily delete data previously imported into RacingCoach. You may separately request deletion of applicable stored information.',
        'RacingCoach is an independent service and is not affiliated with, endorsed by, or sponsored by iRacing or Discord unless expressly stated otherwise.',
      ],
    },
    {
      heading: '4. Coaching Analysis',
      blocks: [
        'RacingCoach uses automated analysis to examine telemetry, identify driving patterns, and provide coaching recommendations.',
        'Information submitted for analysis may be transmitted to contracted technology providers solely as necessary to provide the requested functionality and other purposes disclosed in this policy.',
      ],
    },
    {
      heading: '5. Data Sharing',
      blocks: [
        'We do not sell personal information in exchange for money.',
        'We share information with service providers that process it for us, only as needed for the features you use:',
        {
          list: [
            'Render: application hosting and our database (United States).',
            'Stripe: subscription payments (Stripe also processes payment details as an independent controller).',
            'Resend: account emails, such as password resets and privacy request notices.',
            'OpenAI, Anthropic, and DeepSeek: AI coaching, analysis, and speech to text. Each AI feature uses one provider at a time, and receives only the measurements and text that feature needs.',
            'Google Cloud Text-to-Speech, ElevenLabs, and OpenAI: the voices that read coaching and commentary aloud (text only).',
            'Runway and LiveKit: the AI Coach’s animated avatar, only while you use it. They receive the Coach’s spoken answers as audio and your connection details (such as your IP address), but not your microphone, your questions, your name, email address, account, or telemetry. We delete each session at Runway when it ends and keep no recording.',
            'Cloudflare: file storage for data exports and site media, and the encrypted private connection to the computer described below.',
            'Google: Sign in with Google, only if you choose it.',
            'Map providers, for Lap Compare’s maps and 3D Track Analysis: Esri (satellite imagery), Cesium (3D terrain, Cesium ion), and Google (photorealistic 3D map tiles, Google Map Tiles API). See below for what each receives.',
          ],
        },
        'Some AI features, and AI Memory, may instead use AI models that run on a computer operated by RacingCoach in the United States. Information sent to it is used only to produce the requested answer, and is not shared with anyone else.',
        'When you connect Discord or iRacePlan, information is exchanged with them at your request, under their own terms. Your computer downloads the RacingCoach collector and its updates from GitHub. Esri’s satellite map images are fetched by our server, so Esri does not receive your information. When you open 3D Track Analysis, your browser loads 3D terrain directly from Cesium and, if photorealistic 3D maps are offered to you and you choose them, map tiles directly from Google. They receive your IP address, browser details, and the area of the map being viewed, as any website you load content from does, but not your name, email address, account, or telemetry. Cesium’s privacy policy is at https://cesium.com/legal/privacy/ and Google’s at https://policies.google.com/privacy.',
        { subheading: 'Within RacingCoach' },
        {
          list: [
            'RacingCoach coaches and administrators can view every driver’s recorded laps, to provide coaching. Laps uploaded by coaches are visible to all users.',
            'Your live session on Live Racing can be watched by you, by coaches and administrators, and by the accounts you add under Who Can Watch Me.',
            'Administrators can see account details, subscriptions, and the website activity log, to run and secure the Services.',
            'If you turn on AI Memory, administrators can review the memories proposed from your conversations before they are used, and can open your memory space to answer a privacy or support request.',
          ],
        },
        'We may also disclose information when required by law, to protect the security of the Services, or as part of a legitimate business transfer, subject to applicable legal requirements.',
      ],
    },
    {
      heading: '6. Data Storage and Security',
      blocks: [
        'We use reasonable technical and organizational safeguards designed to protect information against unauthorized access, alteration, disclosure, and destruction.',
        'These safeguards may include encrypted communications, authentication controls, restricted system access, monitoring, and other security measures.',
        'However, no internet-connected service can guarantee absolute security.',
      ],
    },
    {
      heading: '7. Data Retention',
      blocks: [
        'We retain personal information for as long as reasonably necessary to provide the Services, fulfill the purposes described in this policy, meet legal obligations, resolve disputes, and enforce our agreements.',
        'Different categories of information are kept for different periods:',
        {
          list: [
            'Lap telemetry and the Debrief Coach analyses and AI lap summaries saved from it are kept only for the limited periods described in Section 8.',
            'Account records, settings, racing results, and coaching instructions are kept while your account is open.',
            'Activity logs sent by the RacingCoach collector are kept for 90 days.',
            'AI Memory: each memory is kept until you or an administrator delete it, its category’s retention period ends, you turn AI Memory off, or you delete your account.',
            'Billing, subscription, and cancellation records are kept as long as reasonably necessary for accounting, tax, and legal obligations, including after an account is deleted.',
            'Website activity log: IP addresses and browser details (user agent, screen size, and browser language) are removed 13 months after each visit; the rest of each entry, the pages viewed and controls clicked, is kept as long as reasonably necessary to improve the Services.',
            'Records of AI feature use, and of 3D map use (when you opened the 3D view, which map and settings, how many map tiles your browser loaded, and map errors), are kept for 400 days, and their IP addresses are removed after 13 months. Security logs are kept as long as reasonably necessary for security and fraud prevention.',
            'Records of privacy requests are kept for 3 years after the request is closed, to show how it was handled. Data exports you request are deleted 72 hours after they are made.',
            `Records of your cookie choices are kept for 3 years after each choice, to show the choices you made, and then deleted. Your choice itself is remembered in your browser for ${DEFAULT_CONSENT_REVIEW_DAYS} days, after which we ask again.`,
          ],
        },
        'Deleting your account from My Settings deletes your lap telemetry and the other information tied to your account, except the billing records, cancellation feedback (without your name and email address), security logs, records of your cookie choices and privacy requests (no longer linked to your account) described above. Your website activity log entries are anonymized: they are no longer linked to your account or browser, and lose your IP address, browser details, referring page, and the text of what you clicked.',
      ],
    },
    {
      heading: '8. Lap Telemetry Retention and Deletion',
      id: 'lap-telemetry-retention',
      blocks: [
        `RacingCoach.app, operated by ${BUSINESS_OPERATOR}, retains identifiable lap telemetry for a limited period based on the user's membership level. Lap telemetry means the laps recorded by the RacingCoach collector and uploaded to your account, which include measurements such as speed, pedal, steering, gear, tire, fuel, and track position for every sample of a lap, and the Debrief Coach analyses and AI lap summaries saved from them.`,
        {
          list: [
            'Bronze (free) members: up to thirty (30) days after the lap was completed.',
            'Silver members: up to sixty (60) days after the lap was completed.',
            'Gold members: up to ninety (90) days after the lap was completed.',
          ],
        },
        { strong: 'Under no circumstances will identifiable lap telemetry remain in active application storage for more than ninety (90) days after the lap was completed.' },
        'Retention periods are calculated from the original completion time of each lap as recorded by the RacingCoach collector (or the time we received the lap, if that is earlier), not the date on which telemetry is uploaded, imported, analyzed, or reprocessed. Uploading a lap again never restarts its retention period. Saved Debrief Coach analyses and AI lap summaries are subject to the same periods, calculated from the time the analysis or summary was saved.',
        'When a lap\'s applicable retention period expires, RacingCoach.app automatically makes the associated telemetry unavailable throughout the Services, including the website, coaching and AI analysis features, and integrations, and schedules its permanent deletion from active application storage. Each lap\'s scheduled deletion date is shown with your recorded laps.',
        'These periods reflect the amount of lap history each membership level provides for lap comparison and coaching. We do not keep lap telemetry longer than needed for that purpose.',
        { subheading: 'Membership Changes' },
        {
          list: [
            'Upgrading extends the retention period of laps that have not yet expired to the new level\'s period.',
            'Downgrading shortens the retention period of laps that have not yet expired to the new level\'s period. Laps older than the new period become unavailable immediately and are deleted.',
            'When a paid membership is canceled or not renewed, it remains in effect until the end of the paid period. The account then becomes a Bronze membership, and the Bronze period applies to its laps.',
            'As a grace period and a measure of goodwill, when a Gold membership ends, laps that were within the Gold period remain available for seven (7) days after the end of the paid period, but never more than ninety (90) days after they were completed.',
          ],
        },
        'Previously deleted or expired telemetry cannot be recovered by upgrading, renewing, or resubscribing, or by uploading the lap again from the RacingCoach collector. You can download a lap from your recorded laps before its deletion date if you wish to keep a copy.',
        { subheading: 'Laps Stored on Your Computer' },
        'The RacingCoach collector keeps a local copy of each lap on your computer only until the lap has been uploaded and its track positions have been added. Laps that are not uploaded are deleted from your computer ninety (90) days after they were completed, and laps that RacingCoach.app refuses because their retention period has already expired are deleted from your computer immediately. To capture track positions, the collector turns on the iRacing simulator\'s telemetry recording; the collector deletes iRacing telemetry (.ibt) files in your iRacing telemetry folder that are more than ninety (90) days old.',
        { subheading: 'Information Not Covered by These Periods' },
        {
          list: [
            'A lap you select as your Target Lap is reference content you choose. It is kept until you replace or remove it, or delete your account.',
            'Expert Laps provided by RacingCoach coaches are coaching content made available to all users and are not subject to these periods.',
            'Track maps and outlines derived from laps do not identify you and are kept.',
          ],
        },
        { subheading: 'Deletion on Request, Backups, and Service Providers' },
        `You may delete your account at any time from My Settings, which immediately deletes your lap telemetry from active application storage, or delete your lap telemetry and other personal data before the applicable retention period expires from My Settings > Privacy & Data Rights or by contacting ${SUPPORT_EMAIL}, subject to any lawful exceptions.`,
        'Limited copies of information may remain temporarily in database backups kept by our hosting provider for disaster recovery under its backup retention schedule. Such backups are not used for ordinary application access, and expired lap telemetry in data restored from a backup is made unavailable automatically and deleted under these rules before the restored data is used.',
        'When you use AI coaching features, measurements derived from your laps are sent to the technology providers that generate coaching responses. Those providers handle that information under their own terms and retention practices, and deletion of lap telemetry from RacingCoach.app does not delete copies such providers may hold.',
        'Other categories of personal information, including account records, payment information, security logs, and racing results, are subject to the separate retention periods described in Section 7.',
      ],
    },
    {
      heading: '9. Your Privacy Rights',
      id: 'your-rights',
      blocks: [
        'Depending on your location and applicable law, you may have rights to:',
        {
          list: [
            'Access the personal information we maintain about you, and information about how we use it.',
            'Correct inaccurate information.',
            'Have eligible personal information deleted.',
            'Receive the information you provided to us in a portable, machine-readable format.',
            'Withdraw consent at any time where processing depends on consent, without affecting processing that took place before you withdrew it. For cookies, use the Cookie Settings link at the bottom of every page; for AI Memory, the switch in My Settings.',
            'Object to or restrict certain processing, including processing based on legitimate interests.',
            'Lodge a complaint with the data protection supervisory authority where you live or work, or where an alleged infringement took place.',
          ],
        },
        { subheading: 'How to Make a Request' },
        'If you have an account, use My Settings > Privacy & Data Rights. There you can see the categories of information we hold and why, download a full or portable copy, correct your name and settings, delete chosen information or your whole account, and submit other requests, and follow their progress.',
        `If you do not have an account, no longer have one, or cannot sign in, use https://racingcoach.app/privacy-request or write to ${SUPPORT_EMAIL}.`,
        { subheading: 'Verifying Your Identity' },
        'To protect your information, we confirm it is you before acting on a request: by your signed-in account, and before downloads and deletions by your password or a code we email to you; or, for requests made without signing in, by a link we email to the address you give. We may ask for more information if we cannot otherwise confirm your identity.',
        { subheading: 'Response Times' },
        'We answer within one month of receiving your request. If a request is complex, or we receive many, we may extend this by up to two further months; if so, we will tell you within the first month and explain why. If we decline a request, we will tell you why and how you can complain.',
        { subheading: 'Limits on Deletion' },
        'Some information is kept after a deletion request where the law requires or allows it, as described in Section 7: for example, billing records for accounting and tax, records of your consent choices, and the record of your request. Copies in database backups are deleted on our hosting provider’s backup schedule, and deletions are made again before any restored copy is used.',
      ],
    },
    {
      heading: '10. Cookies and Similar Technologies',
      id: 'cookies',
      blocks: [
        'Our website uses strictly necessary cookies and browser storage to keep you signed in, protect sign-ins, remember your cookie choices, and remember the language, theme, units, and layout you pick. These are needed to provide the website and are used on the basis of our legitimate interest in providing it as you request.',
        'With your consent only, the website also uses analytics cookies for our own activity log of page views and clicks. They are off until you choose Accept All, or turn Analytics on in Customize. Choosing Reject All, or closing or ignoring the banner, leaves them off, and you can use the website either way.',
        measurementDisclosure,
        'Accepting the Terms of Service or acknowledging this Privacy Policy is not consent to optional cookies; we ask about those separately in the cookie banner.',
        'You can change or withdraw your choice at any time with the Cookie Settings link at the bottom of every page. Withdrawing takes effect immediately and deletes the analytics cookie and browser storage. Our Cookie Policy at https://racingcoach.app/cookies lists every cookie we use, what it is for, and how long it lasts.',
      ],
    },
    {
      heading: "11. Children's Privacy",
      blocks: [
        'RacingCoach is not directed to children under the age of 13, and we do not knowingly collect personal information from children under 13.',
        'If we learn that a user is under 13, we will delete their account and the personal information associated with it. If you believe a child under 13 has created an account, please contact us using the details in Section 14.',
        'Users under the age of majority in their jurisdiction should obtain permission from a parent or legal guardian before using the Services.',
      ],
    },
    {
      heading: '12. International Data Processing',
      blocks: [
        `RacingCoach.app is operated by ${BUSINESS_OPERATOR} from the United States, and our servers and database are hosted in the United States. If you use the Services from another country, including from the European Economic Area, the United Kingdom, or Switzerland, your information is transferred to and processed in the United States.`,
        'Some of our service providers, for example for hosting, payments, email delivery, speech, and AI coaching, may also process information in the United States or other countries. When an AI feature uses a DeepSeek model, the information that feature sends is processed in the People’s Republic of China, which the European Commission has not found to provide an adequate level of data protection.',
        'Where the law of your country requires a transfer mechanism, we rely on mechanisms recognized under that law, such as the Standard Contractual Clauses approved by the European Commission (with the UK Addendum where applicable) in our service providers’ data processing terms, or a provider’s certification under the EU-U.S. Data Privacy Framework and its UK and Swiss extensions where it participates. You can ask us for more information about these safeguards using the contact details in Section 14.',
      ],
    },
    {
      heading: '13. Changes to This Policy',
      blocks: [
        'We may update this Privacy Policy periodically to reflect changes to our Services, legal requirements, or information practices.',
        'We will publish the updated policy with a revised effective date and provide additional notice when required by law.',
      ],
    },
    {
      heading: '14. Contact Us',
      blocks: [
        'For privacy questions, data requests, or concerns, contact:',
        {
          contact: [
            { text: 'RacingCoach.app' },
            { label: 'Website', text: 'https://racingcoach.app/support', href: '/support' },
            { label: 'Privacy requests', text: 'https://racingcoach.app/privacy-request', href: '/privacy-request' },
            { label: 'Email', text: SUPPORT_EMAIL, href: `mailto:${SUPPORT_EMAIL}` },
            { label: 'Business Operator', text: BUSINESS_OPERATOR },
          ],
        },
      ],
    },
  ],
};

export const termsOfService: LegalDocumentContent = {
  title: 'RacingCoach.app Terms of Service',
  effectiveDate: 'October 28, 2026',
  intro: [
    'Welcome to RacingCoach.app.',
    'These Terms of Service ("Terms") govern your access to and use of the RacingCoach website, applications, telemetry collection software, coaching tools, analytics, integrations, and related services (collectively, the "Services").',
    `The Services are operated by ${BUSINESS_OPERATOR} ("RacingCoach," "we," "our," or "us").`,
    'By creating an account, purchasing a subscription, or accessing the Services, you agree to these Terms.',
    'If you do not agree, you must not use the Services.',
  ],
  sections: [
    {
      heading: '1. Description of Services',
      blocks: [
        'RacingCoach is a sim-racing performance analysis and coaching platform.',
        'Features may include:',
        {
          list: [
            'Automated driving analysis and coaching recommendations.',
            'Real-time in-car voice coaching and visual guidance.',
            'Telemetry collection, visualization, and analysis.',
            'Lap, sector, corner, and performance comparisons.',
            'Driving history and progress tracking.',
            'Track-specific braking, throttle, and driving recommendations.',
            'Integrations with supported racing simulators and third-party platforms.',
            'Community and Discord-based coaching functionality.',
          ],
        },
        'Features and availability may vary by subscription plan, supported simulator, and technical compatibility.',
      ],
    },
    {
      heading: '2. Account Registration and Eligibility',
      blocks: [
        'You must provide accurate account information and maintain the confidentiality of your login credentials.',
        'You are responsible for activities conducted through your account, except where applicable law provides otherwise.',
        'You must be at least 13 years old, or the minimum age required to use the Services in your jurisdiction, whichever is higher. If you are under the age of majority, you must have the consent of a parent or legal guardian.',
        'We may suspend or terminate accounts that violate these Terms, subject to applicable law.',
      ],
    },
    {
      heading: '3. Subscriptions, Payments, and Renewals',
      blocks: [
        'Certain RacingCoach features require a paid subscription.',
        'Subscription pricing, billing frequency, included features, and applicable taxes will be disclosed before purchase.',
        'If you purchase a recurring subscription, it will automatically renew at the disclosed interval unless you cancel before the next renewal, subject to applicable law.',
        'You authorize our payment processor to charge the payment method associated with your subscription for applicable recurring fees.',
        `You may cancel through the available subscription management interface or by contacting ${SUPPORT_EMAIL}.`,
        'Unless otherwise required by law or expressly stated in the purchase terms, cancellation stops future renewals, and access continues until the end of the current paid billing period.',
        'Refund eligibility is governed by the refund policy disclosed at purchase and applicable consumer protection laws.',
        'We may change subscription prices with advance notice as required by law. Material price changes will not take effect without any consent required by applicable law.',
      ],
    },
    {
      heading: '4. Acceptable Use',
      blocks: [
        'You agree not to:',
        {
          list: [
            'Use RacingCoach for unlawful or fraudulent purposes.',
            'Attempt unauthorized access to accounts, servers, databases, or infrastructure.',
            'Circumvent subscription, licensing, or security controls.',
            'Distribute malware or interfere with service operations.',
            'Use automated systems to abuse or overload the Services.',
            'Reverse engineer, copy, or redistribute proprietary RacingCoach software except where permitted by law.',
            'Resell or commercially exploit the Services without written authorization.',
            'Upload data that you do not have the right to provide.',
            'Misrepresent your identity or impersonate other users.',
          ],
        },
      ],
    },
    {
      heading: '5. Telemetry and User-Provided Data',
      blocks: [
        'You retain ownership of original data that you lawfully own and submit to RacingCoach.',
        'You grant RacingCoach a nonexclusive, worldwide license to host, store, reproduce, process, transform, and display your submitted data solely as reasonably necessary to operate, maintain, secure, and improve the Services as described in these Terms and our Privacy Policy.',
        'This license does not transfer ownership of your original data to RacingCoach.',
        'You represent that you have the necessary rights or permissions to submit and authorize processing of the data.',
        'You acknowledge that simulator telemetry, track information, and racing results may also be subject to third-party intellectual property rights, licenses, and terms.',
        'RacingCoach does not claim ownership of third-party simulator data or content merely because it processes or displays that information.',
        { subheading: 'Telemetry Storage and Retention' },
        'Lap telemetry storage is a time-limited feature of the RacingCoach.app membership levels.',
        'The Bronze (free) membership provides up to thirty (30) days of lap telemetry retention, Silver memberships up to sixty (60) days, and Gold memberships up to ninety (90) days, measured from the original completion time of each lap.',
        'Lap telemetry is automatically made unavailable and removed when its applicable retention period expires. No membership level permits retention of identifiable lap telemetry in active application storage beyond ninety (90) days.',
        'Membership changes may shorten or extend the retention period for existing, unexpired laps, but will not restore telemetry that has already expired or been deleted. When a paid membership is canceled or not renewed, the Bronze retention period applies once the paid period ends, except that laps covered by a Gold membership remain available for a seven (7) day grace period after the paid period ends, as described in the Privacy Policy.',
        'You are responsible for downloading any lap telemetry you wish to preserve before its deletion date, using the download feature available with your recorded laps.',
        'The retention and deletion of lap telemetry, including after a membership is canceled or expires, is further described in the "Lap Telemetry Retention and Deletion" section of our Privacy Policy.',
      ],
    },
    {
      heading: '6. Coaching and Recommendations',
      blocks: [
        'RacingCoach uses automated analysis to provide driving recommendations.',
        'These recommendations are generated from available telemetry, algorithms, statistical models, and other information.',
        { strong: 'Coaching recommendations are informational and may be inaccurate, incomplete, or unsuitable for a particular driving situation.' },
        'You acknowledge that:',
        {
          list: [
            'Recommendations do not guarantee faster lap times, improved ratings, race victories, or specific results.',
            'Telemetry analysis may be affected by incomplete or inaccurate data.',
            'Automated analysis may produce incorrect or inconsistent conclusions.',
            'You are responsible for evaluating recommendations before applying them.',
            'Real-time coaching may not account for every racing condition or unexpected event.',
          ],
        },
        'RacingCoach is intended for simulated racing environments and is not a substitute for professional instruction or safety training for real-world motorsports.',
        'Do not rely on RacingCoach for real-world vehicle operation or safety-critical driving decisions.',
      ],
    },
    {
      heading: '7. Real-Time Coaching and Software Operation',
      blocks: [
        'RacingCoach may provide live voice instructions, alerts, and visual overlays during simulator sessions.',
        'You are responsible for configuring these features appropriately and ensuring that they do not interfere with safe, lawful, or compliant use of your simulator and related equipment.',
        'We do not guarantee uninterrupted telemetry collection, immediate coaching responses, precise synchronization, or compatibility with every hardware or software configuration.',
        'Software updates, network latency, simulator changes, and system performance may affect functionality.',
      ],
    },
    {
      heading: '8. Third-Party Platforms and Integrations',
      blocks: [
        'RacingCoach may interact with independently operated services, including iRacing and Discord.',
        'These services are governed by their own terms, policies, technical requirements, and access restrictions.',
        'You are responsible for complying with applicable third-party terms.',
        'RacingCoach does not guarantee continued compatibility, availability of external APIs, or uninterrupted access to third-party data.',
        'Third-party providers may modify, restrict, suspend, or discontinue their services or integrations.',
        'Unless expressly stated otherwise, RacingCoach is an independent product and is not endorsed by, sponsored by, or officially affiliated with iRacing, Discord, or other third-party providers.',
        'All third-party trademarks remain the property of their respective owners.',
      ],
    },
    {
      heading: '9. Intellectual Property',
      blocks: [
        'The RacingCoach software, website design, proprietary algorithms, coaching systems, original content, graphics, branding, and other original materials are owned by RacingCoach or its licensors and are protected by applicable intellectual property laws.',
        'Subject to compliance with these Terms, we grant you a limited, nonexclusive, nontransferable, revocable license to access and use the Services for their intended purposes during your authorized access period.',
        'You may not copy, distribute, sublicense, sell, or commercially exploit proprietary RacingCoach technology without prior written permission, except where applicable law permits otherwise.',
        'Nothing in these Terms transfers ownership of third-party intellectual property to RacingCoach.',
      ],
    },
    {
      heading: '10. Service Availability and Modifications',
      blocks: [
        'We may update, modify, replace, or discontinue features to maintain security, improve performance, respond to third-party changes, or support business operations.',
        'We do not guarantee that every feature will remain available indefinitely.',
        'Where required by law, we will provide notice of material changes and any applicable remedies.',
      ],
    },
    {
      heading: '11. Suspension and Termination',
      blocks: [
        'We may suspend or terminate access when reasonably necessary to address security risks, suspected fraud, unlawful activity, material violations of these Terms, or other legitimate operational concerns.',
        'Where appropriate and legally required, we will provide notice and an opportunity to remedy a violation.',
        'You may stop using the Services or cancel your subscription at any time.',
        'Termination does not automatically eliminate payment obligations already lawfully incurred or rights and obligations intended to survive termination.',
      ],
    },
    {
      heading: '12. Disclaimers',
      blocks: [
        'TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, THE SERVICES ARE PROVIDED "AS IS" AND "AS AVAILABLE."',
        'WE DISCLAIM IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NON-INFRINGEMENT TO THE EXTENT SUCH DISCLAIMERS ARE LEGALLY PERMITTED.',
        'WE DO NOT WARRANT THAT THE SERVICES WILL BE ERROR-FREE, UNINTERRUPTED, COMPLETELY SECURE, OR THAT COACHING RECOMMENDATIONS WILL PRODUCE SPECIFIC PERFORMANCE RESULTS.',
        'Nothing in these Terms excludes warranties or consumer rights that cannot lawfully be excluded.',
      ],
    },
    {
      heading: '13. Limitation of Liability',
      blocks: [
        'TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, RACINGCOACH AND ITS OPERATORS WILL NOT BE LIABLE FOR INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES, INCLUDING LOST PROFITS, LOST DATA, OR BUSINESS INTERRUPTION ARISING FROM USE OF THE SERVICES.',
        'TO THE MAXIMUM EXTENT PERMITTED BY LAW, OUR AGGREGATE LIABILITY ARISING FROM OR RELATING TO THE SERVICES WILL NOT EXCEED THE GREATER OF (A) THE AMOUNT YOU PAID TO RACINGCOACH DURING THE 12 MONTHS BEFORE THE EVENT GIVING RISE TO THE CLAIM OR (B) US $100.',
        'This limitation does not apply where prohibited by law and does not exclude liability that cannot legally be limited, including applicable liability for fraud, intentional misconduct, or personal injury.',
      ],
    },
    {
      heading: '14. Indemnification',
      blocks: [
        'To the extent permitted by applicable law, you agree to indemnify and hold RacingCoach harmless from third-party claims, damages, and reasonable costs arising from your unlawful use of the Services, willful misconduct, or material violation of these Terms.',
        'This provision does not require you to indemnify RacingCoach for its own negligence, misconduct, or violations of law.',
      ],
    },
    {
      heading: '15. Governing Law and Disputes',
      blocks: [
        'These Terms are governed by the laws of the Commonwealth of Kentucky, United States, without regard to conflict-of-law principles, except where mandatory consumer protection laws provide otherwise.',
        'Any disputes will be handled in courts of competent jurisdiction, subject to applicable law and any mandatory consumer rights.',
        'Nothing in these Terms prevents consumers from exercising nonwaivable rights available in their jurisdiction.',
      ],
    },
    {
      heading: '16. Changes to These Terms',
      blocks: [
        'We may revise these Terms to reflect changes in our Services, business operations, or legal obligations.',
        'Updated Terms will be published with a revised effective date. We will provide additional notice and obtain consent where legally required for material changes.',
      ],
    },
    {
      heading: '17. Contact Information',
      blocks: [
        'For questions regarding these Terms, contact:',
        {
          contact: [
            { text: 'RacingCoach.app' },
            { label: 'Website', text: 'https://racingcoach.app', href: '/' },
            { label: 'Email', text: SUPPORT_EMAIL, href: `mailto:${SUPPORT_EMAIL}` },
            { label: 'Business Operator', text: BUSINESS_OPERATOR },
          ],
        },
      ],
    },
  ],
};

const KIND_NAMES: Record<InventoryItem['kind'], string> = {
  cookie: 'Cookie',
  localStorage: 'Local storage',
  sessionStorage: 'Session storage',
};

// One category's rows of src/lib/cookieInventory.ts as a table, so the policy always lists what the site sets
function inventoryTable(category: InventoryItem['category'], caption: string): LegalBlock {
  return {
    table: {
      caption,
      headers: ['Name', 'Type', 'Provider', 'Purpose', 'Duration'],
      rows: COOKIE_INVENTORY.filter((item) => item.category === category).map((item) => [
        item.name,
        `${KIND_NAMES[item.kind]}, ${item.firstParty ? 'first-party' : 'third-party'}${item.httpOnly ? ', not readable by page scripts (HttpOnly)' : ''}`,
        item.provider,
        item.purpose,
        item.duration,
      ]),
    },
  };
}

export const cookiePolicy: LegalDocumentContent = {
  title: 'RacingCoach.app Cookie Policy',
  effectiveDate: 'December 15, 2026',
  intro: [
    `This Cookie Policy explains how RacingCoach.app, operated by ${BUSINESS_OPERATOR}, a company based in Kentucky, United States ("we," "our," or "us"), uses cookies and similar technologies on the racingcoach.app website. It should be read together with our Privacy Policy, which explains how we handle personal information more generally.`,
    `Version ${COOKIE_POLICY_VERSION}.`,
  ],
  sections: [
    {
      heading: '1. What Cookies and Similar Technologies Are',
      blocks: [
        'Cookies are small text files that a website asks your browser to store and send back on later visits. Websites can also store information in your browser in other ways, such as local storage, which stays until it is cleared, and session storage, which is cleared when you close the browser tab. In this policy, "cookies" includes these similar technologies.',
        'First-party cookies are set on the website you are visiting. Third-party cookies are set on a different website, for example by an advertising or analytics provider. Google may receive cookies on its domains when optional measurement is enabled.',
      ],
    },
    {
      heading: '2. How We Use Them',
      blocks: [
        'We use three kinds:',
        {
          list: [
            'Strictly necessary cookies, which the website needs to work and stay secure, or to provide something you asked for, such as staying signed in or showing pages in the language you chose. They do not require consent and cannot be turned off in Cookie Settings.',
            'Analytics cookies, which are optional and only used if you agree.',
            'Marketing cookies, which require both Analytics and Marketing and measure advertising results, not personalized advertising.',
          ],
        },
      ],
    },
    {
      heading: '3. Strictly Necessary Cookies',
      blocks: [
        'The cookies below that remember your language, theme, units, layout, and Live Racing options store only a choice you made yourself, so the website can show itself as you asked. The sign-in cookies for Google and Discord are only set when you choose to use those services.',
        inventoryTable('necessary', 'Strictly necessary cookies and browser storage'),
      ],
    },
    {
      heading: '4. Analytics and Marketing Cookies (Optional)',
      blocks: [
        'With your consent, our website keeps its own activity log: the address and title of each page you view (with any secret values removed from the address), the page you came from, each link, button, or other control you click and its visible label, your screen size and language, and, added by our server when the information arrives, your IP address, your browser user agent, and your account if you are signed in. It never records anything you type into a form. We use it to understand how the website is used and to improve it. It is stored in our own database and is not shared with advertisers or analytics companies.',
        'Until you consent, the activity log does not run: no analytics cookie or storage is set and no activity is sent, and our server refuses activity from browsers that have not consented.',
        measurementDisclosure,
        inventoryTable('analytics', 'Analytics cookies and browser storage'),
        inventoryTable('marketing', 'Marketing cookies'),
      ],
    },
    {
      heading: '5. Third-Party Services',
      blocks: [
        'With your permission, Google loads its measurement script. Google privacy policy: https://policies.google.com/privacy. We cannot delete cookies on other domains.',
        'Some features take you to another company’s website when you choose to use them. That website may set its own cookies under its own policies, which we do not control and cannot delete:',
        {
          list: [
            'Stripe, when you subscribe or pay (Stripe Checkout): https://stripe.com/privacy',
            'Google, when you choose to sign in with Google: https://policies.google.com/privacy',
            'Discord, when you choose to connect your Discord account: https://discord.com/privacy',
            'GitHub, when you download the RacingCoach collector: https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement',
          ],
        },
        'You can manage or delete those cookies in your browser or through those companies’ own settings.',
      ],
    },
    {
      heading: '6. How We Ask for and Record Consent',
      id: 'consent',
      blocks: [
        'The first time you visit, a banner offers Accept All, Reject All, and Customize, presented equally. No optional cookie is used before you choose, and scrolling, browsing, or closing the page is not taken as consent. You can use the website whichever you choose.',
        `Your choice is stored in the cookie_consent cookie for ${DEFAULT_CONSENT_REVIEW_DAYS} days. After that, or sooner if we make a significant change to how we use optional cookies, we ask again; until you answer, optional cookies stay off. A choice applies to the browser you made it in, so you may be asked again on another device, even if you are signed in.`,
        'To be able to show the choices you made, we keep a record of each one: a random identifier for your browser, your account if you are signed in (or sign in later on that browser), the date and time (UTC), the choices you made and whether you accepted, rejected, customized, updated, or withdrew consent, the versions of this policy and of the banner you were shown, the language they were shown in, whether you made the choice in the banner or in Cookie Settings, and the region your visit came from when our hosting network provides it. We do not store your IP address, browser details, or precise location with it. These records are kept for 3 years after each choice and then deleted.',
      ],
    },
    {
      heading: '7. Changing or Withdrawing Your Consent',
      id: 'cookie-settings',
      blocks: [
        'You can change your choice at any time, as easily as you made it, with the Cookie Settings link at the bottom of every page, or here:',
        { cookieSettings: 'Open Cookie Settings' },
        'Withdrawing a choice stops the corresponding measurement and removes its cookies and storage on our site. Turning off Analytics also turns off Marketing. This does not sign you out or undo past processing. Contact us to request deletion.',
        'You can also block or delete cookies in your browser settings. If you block strictly necessary cookies, signing in and some other features will not work.',
      ],
    },
    {
      heading: '8. Changes to This Policy',
      blocks: [
        'We will update this policy when the cookies we use change, with a new version and effective date. If we start using a new kind of optional cookie or use one for a new purpose, we will ask for your consent again before using it.',
      ],
    },
    {
      heading: '9. Contact Us',
      blocks: [
        'For questions about this policy or our use of cookies, contact:',
        {
          contact: [
            { text: 'RacingCoach.app' },
            { label: 'Website', text: 'https://racingcoach.app/support', href: '/support' },
            { label: 'Email', text: SUPPORT_EMAIL, href: `mailto:${SUPPORT_EMAIL}` },
            { label: 'Business Operator', text: BUSINESS_OPERATOR },
          ],
        },
      ],
    },
  ],
};
