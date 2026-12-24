# MarthSign (sign.andrewmarth.com)

MarthSign is the portal's e-signature service: our own build of the open-source Documenso app (AGPL-3.0), renamed
and restyled, on Cloud Run (service `documenso`, project `my-homes-documenso`, region us-central1; Google Cloud
doesn't rename those). Signers only ever sign inside the portal's signing page (`sign.html`).

What `marthsign.patch` changes:

- **No email, ever:** the mailer sends nothing and opens no connection (`packages/email/mailer.ts`,
  `packages/email/transports/build-transport.ts`), so no setting or job can send mail. Every document's email
  settings read as off (`extractDerivedDocumentEmailSettings` in `packages/lib/types/document-email.ts`), so no job
  writes an "email sent" record either. The service needs no SMTP settings.
- **The phone is the signer's ID:** MarthSign's API takes a `phone` (+1 and 10 digits) for each signer, not an email
  (`ZRecipientPhoneSchema` in `packages/lib/types/recipient.ts`). It's kept in the database column the app calls
  "email" (renaming it would break every upgrade); a check constraint (migration
  `20261207120000_marthsign_recipient_phone`) lets nothing but a phone (or nothing) into it. Wherever a signer's email
  showed, the formatted phone shows instead.
- **Only signing, the lookup page and the portal's calls are open** (`apps/remix/server/router.ts`, `MARTHSIGN_OPEN`):
  sign-in, sign-up, password and email screens, the logged-in app, `/sign/...`, `/d/...` and `/share/...` are gone.
  Their pages land on the lookup page; anything else is not found. Sessions are off (`getOptionalSession`);
  `/api/auth/session-json` stays open because every page asks it, and it always answers "none".
- **Signing pass** (`packages/lib/server-only/marthsign/pass.ts`): the portal's phone check (a fresh text code each
  time the document is opened) is recorded as a "verified" audit event (time, phone, name, IP, device and browser),
  and MarthSign answers with a pass. The signing screen opens only with the newest pass (12 hours at most), and takes
  fields, the finish or a decline only once that pass's consent is recorded (a "consented" audit event, sent when the
  signer taps I Agree in the portal). IPs are the last X-Forwarded-For entry (Cloud Run's own).
- **Certificate** (`packages/lib/server-only/marthsign/certificate.ts`): a header (title, the 16-letter document ID)
  and one timeline of blocks in Arizona time: each signer's verification and consent, each field's newest fill (with
  what was filled in), each signer's finish, and the document's completion. Portal colors, Bricolage Grotesque and
  Familjen Grotesk (Google Fonts; the Dockerfile downloads them, checked against fixed SHA-256s).
- **Lookup page** (`apps/remix/app/routes/_index.tsx`, sign.andrewmarth.com itself): one box for a document ID. A
  completed document shows its signed PDFs and its certificate, each to view or download
  (`/api/marthsign/document/:id/...`).
- **The portal's server calls** (`apps/remix/server/api/marthsign/route.ts`): `/api/marthsign/verified`,
  `/consented` and `/admin` answer only calls carrying `MARTHSIGN_ADMIN_KEY` (Secret Manager; the portal API has the
  same one). `/admin` runs MarthSign's own admin procedures and stats as its first admin user, for the portal's
  MarthSign Admin page (`marthsign-admin.html`): everything but sign-in, billing, the license, email and the site
  banner (it only showed in the logged-in app). `/stamp` fills a PDF in for the portal's contract templates (the
  Buyer Breakdown's Generate Contract): it unlocks an owner-locked PDF and draws each fill with the signing renderer
  (the same 8pt blue Arial bold italic and "X" as a signed field; each text line left, centered or right, as the template's box says), a long text running across its box's lines in
  whole words, dropping every line of that box to 7pt, then 6pt, then cut off. It reads and writes nothing in the
  database. No fills: just the unlocked PDF.
- **Name:** `marthsign-rebrand.sh` (added by the patch, run by Cloud Build) writes MarthSign wherever the app writes
  its name: screens, page titles, the disclosure, the PDFs' signing reason and certificate, translations. The logos,
  icons and certificate logo are MarthSign's (the icons are the portal's).
- **Look:** the portal's palette (`packages/ui/styles/theme.css`, `packages/tailwind-config`), always light, and its
  soft look on the signing screen's bottom card, buttons and pop-ups (class hooks `ms-ui-*` on the shared button,
  dialog and field parts) and on the lookup page.
- **Signing screen** (`/embed/sign/...`, what the portal shows full-screen): the portal's header (logo, Back,
  Sign Out) and hero at the top, then the document, all one page scroll (`components/embed/marthsign-hero.tsx`;
  Back and Sign Out are messages to the portal). A download button in place of the Actions menu.
- **Signatures:** always the default, the signer's name typed; no draw-or-type pop-up. The portal asks for consent
  (the same e-signature consent text) before the signing screen can be used.
- **Fields on the signing screen look as they will when signed** (`universal/field-renderer/marthsign-field-look.ts`,
  shared with the PDF): signatures and initials in their frame ("Sign Here" / "INI" until signed); name and date
  fields are just their text, filled in already, never clicked or counted (the server records them when the signer
  completes); text fields take no more characters than their width fits (the send page sets the limit).
  A frame waiting to be signed is thicker and in the "to do" color; initials are handwritten like the signature.
- **Text boxes of several lines** (the send page's +): the lines share a `lineGroup` in their fieldMeta (a key the
  patch adds to the text field schema), numbered by `lineIndex`. The signer types once and the text runs from line
  to line in whole words (`packages/lib/utils/marthsign-text-lines.ts`).
- **Checkboxes:** one box, its "to do" box until checked, then a blue "X". Signatures, initials and checkboxes are
  required unless the sender made them optional (`fieldMeta.required: false`); a field left blank prints nothing.
- **Signed PDFs:** a rounded frame around each signed signature and initials field, with "Signed by:" notched into
  its top border and, on signatures only, the envelope ID (`envelope_abc…` without the prefix, in capitals) notched
  into its bottom border. Every other field is plain text. The frame is the portal's olive. Signed ink is blue
  (#00208e): signatures and initials keep their usual fonts; name, date, text and number fields are 8pt Arial
  bold italic (DocuSign's size). Arial is Microsoft's own, from its free core fonts package, which the patch's
  Dockerfile downloads and checks against a fixed SHA-256. A typed signature is sized to fill its box. It's all drawn
  into the PDF when the document is sealed, so the seal stays valid.
- Field sizes are set by the portal's send screen (`send.html`), DocuSign-sized: a signature is about 110 x 22 points
  on a letter page.
- It never adds the signing certificate to the signed PDF (there's no login to change the team's "Include the
  Signing Certificate" setting). The portal files the signed PDF and the certificate (from
  `/envelope/{id}/certificate/download`) as separate files in Drive.

## Settings

- `MARTHSIGN_ADMIN_KEY` (Secret Manager, at least 32 characters): on the `documenso` service and on the portal API
  (`portal-api`), the same value.
- No SMTP settings: there's no mail to send.

## Upgrading

The patch has to be applied to every new version. Replace `v2.21.1` with the new tag (here and in `cloudbuild.yaml`):

```
git -c core.autocrlf=false clone --depth 1 --branch v2.21.1 https://github.com/documenso/documenso.git build
cd build
git config core.autocrlf false   # so the patch's new files keep their line endings too
git apply ../marthsign.patch
git ls-files -s | awk '$1=="100755"{print $4}' > .exec-files   # the build restores these files' executable bit
printf '.git\n.github\nnode_modules\n' > .gcloudignore   # gcloud's default list leaves out .gitignore, which the Dockerfile copies
gcloud builds submit --config ../cloudbuild.yaml --project my-homes-documenso --region us-central1 .
gcloud run services update documenso --image us-central1-docker.pkg.dev/my-homes-documenso/marthsign/marthsign:v2.21.1 --project my-homes-documenso --region us-central1
```

Keep `core.autocrlf` off (clone and apply): Windows line endings break the image's shell scripts. If the patch no longer
applies, the files it changes are listed at the top of each section of `marthsign.patch`; the sealing overlay is
`packages/lib/server-only/pdf/insert-field-in-pdf-v2.ts`. After an upgrade, check that no new route got past the
open list in `router.ts` and that no new mail path skips the mailer.
