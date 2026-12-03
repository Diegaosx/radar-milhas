import { describe, expect, it } from "vitest";
import { renderDashboardHtml, resolveDestinationImageUrl } from "../src/api/dashboard.js";

describe("dashboard helpers", () => {
  it("resolves generated destination postcard assets when present on disk", () => {
    expect(resolveDestinationImageUrl("FLN")).toMatch(/^\/assets\/destinations\/FLN\.(jpg|png)$/);
    expect(resolveDestinationImageUrl("ZZZ_NONEXISTENT")).toBeNull();
  });

  it("renders pagination controls, KPI tooltips, API docs and WhatsApp preview modal markup", () => {
    const html = renderDashboardHtml();
    expect(html).toContain("/dashboard/snapshots");
    expect(html).toContain("id=\"pagerBar\"");
    expect(html).toContain("kpi-tip");
    expect(html).toContain("Drift acontece quando");
    expect(html).toContain("id=\"apiDocs\"");
    expect(html).toContain("/oferta-voos");
    expect(html).toContain("/history/:routeId");
    expect(html).toContain("id=\"routeOffersBody\"");
    expect(html).toContain("id=\"offerFilterPills\"");
    expect(html).toContain("COLLECTED_FIRST");
    expect(html).toContain("DETECTED_DEALS");
    expect(html).toContain("Ofertas detectadas");
    expect(html).toContain("focusDetectedDeals()");
    expect(html).toContain("id=\"offerProgramFilter\"");
    expect(html).toContain("Tarifas Salvas");
    expect(html).toContain("totalActiveSnapshotsCount");
    expect(html).toContain("(historico)");
    expect(html).toContain("formatMultilineHtml");
    expect(html).toContain("id=\"previewModal\"");
    expect(html).toContain("copyWhatsappText()");
  });
});
