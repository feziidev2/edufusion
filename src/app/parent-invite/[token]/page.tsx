import ParentInviteClient from "./parent-invite-client";

/**
 * The invite token is a server route param, so the page is a server component
 * that hands it to the client form. Keeping it a server component means the
 * token is read once on the server instead of being pulled into every client
 * bundle.
 */
export default async function ParentInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <ParentInviteClient token={token} />;
}