import { describe, expect, it } from "vitest";
import { renderDashboardHtml, resolveDestinationImageUrl } from "../src/api/dashboard.js";

describe("dashboard helpers", () => {
  it("resolves generated destination postcard assets when present on disk", () => {
    expect(resolveDestinationImageUrl("FLN")).toMatch(/^\/assets\/destinations\/FLN\.(jpg|png)$/);
    expect(resolveDestinationImageUrl("ZZZ_NONEXISTENT")).toBeNull();
  });

  it("renders pagination controls, KPI tooltips and WhatsApp preview modal markup", () => {
    const html = renderDashboardHtml();
    expect(html).toContain("/dashboard/snapshots");
    expect(html).toContain("id=\"pagerBar\"");
    expect(html).toContain("kpi-tip");
    expect(html).toContain("Drift acontece quando");
    expect(html).toContain("id=\"previewModal\"");
    expect(html).toContain("copyWhatsappText()");
  });
});
