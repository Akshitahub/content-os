import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "SocioPosts Data Deletion",
  description: "How to delete your SocioPosts data, including data from a connected Instagram account.",
}

// Meta's "Data deletion instructions URL" (App settings > Basic) points here.
// Keep it in step with what the product actually does: disconnecting clears
// the stored Instagram token (brands/[brandId]/social-connections DELETE),
// and account deletion removes brand data within 30 days (privacy policy §5).
export default function DataDeletionPage() {
  return (
    <article className="prose prose-gray max-w-none">
      <h1 style={{ fontFamily: "Georgia, serif", fontSize: "2rem", fontWeight: 700, marginBottom: "0.5rem" }}>
        Data Deletion Instructions
      </h1>
      <p style={{ color: "#6b7280", fontSize: "0.9rem", marginBottom: "2.5rem" }}>
        Last updated: December 2026 &nbsp;·&nbsp; Contact: socioposts@gmail.com
      </p>

      <Section title="1. Disconnect your Instagram account">
        <p>To stop SocioPosts from accessing your Instagram account and remove the access we store for it:</p>
        <ol>
          <li>Sign in to SocioPosts and open <strong>My Brands</strong>.</li>
          <li>Open the brand connected to Instagram and click <strong>Disconnect</strong> next to the Instagram account.</li>
        </ol>
        <p>This deletes the Instagram access token we hold immediately. SocioPosts can no longer publish to or read from that account.</p>
        <p>You can also remove SocioPosts from Instagram itself: in the Instagram app go to <strong>Settings &rarr; Apps and websites &rarr; Active</strong> and remove <strong>SocioPostsig</strong>, or remove it from your Facebook <strong>Business Integrations</strong> settings.</p>
      </Section>

      <Section title="2. Delete your SocioPosts account and data">
        <p>To delete your account and everything stored with it:</p>
        <ol>
          <li>Sign in to SocioPosts and open <strong>Settings</strong>.</li>
          <li>Choose <strong>Delete account</strong> and confirm.</li>
        </ol>
        <p>We delete your brand data, generated content, scheduled posts, Instagram connection details and the files in our storage (uploaded photos, logos and generated images) within 30 days. Posts already published to Instagram stay on Instagram; delete them there if you want them removed.</p>
      </Section>

      <Section title="3. Ask us to delete your data">
        <p>If you can&rsquo;t sign in, or you want us to do it for you, email <a href="mailto:socioposts@gmail.com" style={{ color: "#6366f1" }}>socioposts@gmail.com</a> from the email address on your account with the subject <strong>&ldquo;Delete my data&rdquo;</strong>. Include your Instagram username if you connected one. We confirm by email and complete the deletion within 30 days.</p>
      </Section>

      <Section title="4. What we keep">
        <p>We keep records the law requires, such as billing and payment records, and security audit logs for up to 12 months. See our <a href="/privacy" style={{ color: "#6366f1" }}>Privacy Policy</a> for details.</p>
      </Section>
    </article>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: "2rem" }}>
      <h2 style={{ fontSize: "1.15rem", fontWeight: 700, marginBottom: "0.75rem", fontFamily: "Georgia, serif" }}>
        {title}
      </h2>
      <div style={{ lineHeight: 1.75, color: "#374151", fontSize: "0.95rem" }}>{children}</div>
    </section>
  )
}
