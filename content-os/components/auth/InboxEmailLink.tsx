const GMAIL_DOMAINS = ["gmail.com", "googlemail.com"]

/** Shows an email address; Gmail addresses link to that account's inbox. */
export function InboxEmailLink({ email }: { email: string }) {
  const address = email.trim()
  const domain = address.split("@").pop()?.toLowerCase() ?? ""

  if (!GMAIL_DOMAINS.includes(domain)) {
    return <span className="font-medium text-foreground">{email}</span>
  }

  return (
    <a
      href={`https://mail.google.com/mail/?authuser=${encodeURIComponent(address)}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open Gmail for ${address} (opens in a new tab)`}
      className="font-medium text-primary underline underline-offset-4"
    >
      {email}
    </a>
  )
}
