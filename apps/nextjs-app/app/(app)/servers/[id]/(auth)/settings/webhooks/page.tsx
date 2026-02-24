import { redirect } from "next/navigation";
import { Container } from "@/components/Container";
import { getServer } from "@/lib/db/server";
import { isUserAdmin } from "@/lib/db/users";
import { getWebhooksForServer } from "@/lib/db/webhooks";
import { WebhookManager } from "./WebhookManager";

export default async function WebhooksSettings(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  const server = await getServer({ serverId: id });
  if (!server) {
    redirect("/setup");
  }

  const isAdmin = await isUserAdmin();
  if (!isAdmin) {
    redirect(`/servers/${id}/dashboard`);
  }

  const webhooks = await getWebhooksForServer({ serverId: server.id });

  return (
    <Container className="flex flex-col">
      <h1 className="text-3xl font-bold mb-2">Webhooks</h1>
      <p className="text-muted-foreground mb-8">
        Configure HTTP webhooks to receive notifications when events occur.
      </p>
      <WebhookManager serverId={server.id} initialWebhooks={webhooks} />
    </Container>
  );
}
