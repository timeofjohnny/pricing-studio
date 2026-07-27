"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import { CircleDollarSign, History, Settings, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/features/studio/workspace-context";
import { AppSwitcher } from "./app-switcher";
import { SaveBar } from "./save-bar";
import { ThemeToggle } from "./theme-toggle";
import { WorkspaceNotices } from "./workspace-notices";

const NAV = [
  { href: "/pricing", label: "Pricing", icon: CircleDollarSign },
  { href: "/history", label: "History", icon: History },
  { href: "/settings", label: "Settings", icon: Settings },
] as const satisfies ReadonlyArray<{ href: Route; label: string; icon: LucideIcon }>;

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { notices, unmigrated } = useWorkspace();

  return (
    <div className="flex min-h-svh bg-background">
      <Sidebar pathname={pathname} />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-3 border-b bg-background/85 px-4 backdrop-blur-sm">
          <AppSwitcher />
          <div className="ml-auto flex items-center gap-2">
            <SaveBar />
            <ThemeToggle />
          </div>
        </header>

        <WorkspaceNotices notices={notices} unmigrated={unmigrated} />

        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}

function Sidebar({ pathname }: { pathname: string }) {
  return (
    <aside className="sticky top-0 hidden h-svh w-52 shrink-0 flex-col border-r bg-sidebar md:flex">
      <div className="flex h-14 items-center gap-2.5 border-b px-4">
        <span className="grid size-7 place-items-center rounded-md bg-primary text-primary-foreground">
          <CircleDollarSign className="size-4" />
        </span>
        <span className="text-sm font-semibold tracking-tight">Pricing Studio</span>
      </div>

      <nav className="flex flex-1 flex-col gap-0.5 p-2">
        {NAV.map((item) => {
          const active = pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "group flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors",
                active
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
              )}
            >
              <item.icon
                className={cn("size-4 shrink-0", active ? "text-primary" : "text-muted-foreground")}
              />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="border-t p-3 text-[11px] leading-relaxed text-muted-foreground">
        Local workspace. Nothing leaves this machine until you push.
      </div>
    </aside>
  );
}
