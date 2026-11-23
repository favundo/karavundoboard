import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import Index from "./pages/Index";
import Province from "./pages/Province";
import Agency from "./pages/Agency";
import Abcroisiere from "./pages/Abcroisiere";
import Stock from "./pages/Stock";
import PrinterInventory from "./pages/PrinterInventory";
import Support from "./pages/Support";
import Gestion from "./pages/Gestion";
import NotFound from "./pages/NotFound";
import SupportDashboard from "./components/support/SupportDashboard";
import SupportCalendar from "./components/support/SupportCalendar";
import SupportPlanningTSI from "./components/support/SupportPlanningTSI";
import SupportArrivees from "./components/support/SupportArrivees";
import SupportStats from "./components/support/SupportStats";
import SupportTelephonie from "./components/support/SupportTelephonie";
import FichePoste from "./pages/FichePoste";
import Rdm from "./pages/Rdm";
import { ThemeProvider } from "./contexts/ThemeContext";
import { loadTechnicians, useAllTechnicians } from "./lib/technicians";

// Une fois, avant le premier rendu : la liste fait foi en base (/gestion).
loadTechnicians();

const queryClient = new QueryClient();

const App = () => {
  // Abonnement à la racine : les libellés lus hors composants
  // (getTechnicianById) se rafraîchissent quand la liste arrive.
  useAllTechnicians();
  return (
  <ThemeProvider>
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Index />} />
          <Route path="/groupes-province" element={<Province />} />
          <Route path="/agences" element={<Agency />} />
          <Route path="/abcroisiere" element={<Abcroisiere />} />
          <Route path="/stock" element={<Stock />} />
          <Route path="/imprimantes-siege" element={<PrinterInventory />} />
          <Route path="/support" element={<Support />}>
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route path="dashboard" element={<SupportDashboard />} />
            <Route path="planning" element={<SupportCalendar />} />
            <Route path="planning-tsi" element={<SupportPlanningTSI />} />
            <Route path="arrivees" element={<SupportArrivees />} />
            <Route path="stats" element={<SupportStats />} />
            <Route path="telephonie" element={<SupportTelephonie />} />
            <Route path="poste/:source/:id" element={<FichePoste />} />
          </Route>
          <Route path="/gestion" element={<Gestion />} />
          {/* File RT provisoire du déménagement (23/11/2026). */}
          <Route path="/rdm" element={<Rdm />} />
          {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
  </ThemeProvider>
  );
};

export default App;
