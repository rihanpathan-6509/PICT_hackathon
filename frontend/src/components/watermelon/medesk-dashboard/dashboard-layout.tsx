import type { CSSProperties, ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { SidebarProvider } from "@/components/ui/sidebar";
import { DashboardSidebar, DashboardTopbar, Replay } from "@/layouts/Shell";
import "./dashboard.css";
export default function DashboardLayout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <SidebarProvider
      defaultOpen
      className="medesk-dashboard h-svh overflow-hidden no-scrollbar"
      style={
        {
          "--sidebar-width": "14.5rem",
          "--sidebar-width-icon": "4.8rem",
        } as CSSProperties
      }
    >
      <DashboardSidebar />
      <main className="flex flex-1 flex-col overflow-hidden bg-sidebar p-0 md:p-2 md:pl-0">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background md:rounded-xl">
          <DashboardTopbar />
          <div key={pathname} className="flex-1 overflow-y-auto">
            <div className="workspace">
              <Replay />
              {children}
            </div>
          </div>
        </div>
      </main>
    </SidebarProvider>
  );
}
