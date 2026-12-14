import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { AppShell } from "@/components/AppShell";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getSession();
  if (!user) redirect("/login");
  // Solo per il contatore "sotto scorta" (campanella e menu): stessa regola di isLow.
  const sottoScorta = await prisma.product
    .count({ where: { quantita: { lte: prisma.product.fields.sogliaMin } } })
    .catch(() => 0);
  return (
    <AppShell user={user} sottoScorta={sottoScorta}>
      {children}
    </AppShell>
  );
}
