namespace PlanMark;

// Where a printed sheet goes on the paper. Apart from Printing.cs, with no Windows-only parts, so that
// win/pdfium-check can check it on a Mac.
static class Placement
{
    // Where a sheet of pw x ph points goes on the paper, and how big, in 1/100 inch from the paper's top-left
    // corner. "area" is the part the printer can reach: its margins needn't be the same on both sides.
    public static (double x, double y, double w, double h) Place(string scaling, double pw, double ph, double paperW, double paperH,
                                                                 double areaX, double areaY, double areaW, double areaH)
    {
        double actual = 100.0 / 72;                            // 1/100 inch per point at real size
        double fit = Math.Min(areaW / pw, areaH / ph);
        double s = scaling == "actual" ? actual : scaling == "shrink" ? Math.Min(actual, fit) : fit;
        double w = pw * s, h = ph * s;
        // Fitted sheets are centered in the printable area, the others on the paper.
        if (scaling == "fit") return (areaX + (areaW - w) / 2, areaY + (areaH - h) / 2, w, h);
        double x = (paperW - w) / 2, y = (paperH - h) / 2;
        // A shrunk sheet, or a small one, always fits the printable area: moved into it if it sticks out.
        if (scaling == "shrink")
        {
            x = Math.Max(areaX, Math.Min(x, areaX + areaW - w));
            y = Math.Max(areaY, Math.Min(y, areaY + areaH - h));
        }
        return (x, y, w, h);
    }
}
