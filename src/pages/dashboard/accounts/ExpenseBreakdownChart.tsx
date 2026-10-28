// Split out of accounts/index.tsx so chart.js/react-chartjs-2 (the
// "vendor-charts" bundle, ~196KB) only downloads once a user actually
// clicks "View Chart" — this component is loaded via React.lazy, not
// imported statically by the page. Before this, the chart library loaded
// the instant the Accounts page opened even though `showChart` defaults
// to false and most visits never toggle it on.
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Title,
  Tooltip,
  Legend,
  ArcElement,
  type ChartData,
} from "chart.js";
import { Bar, Doughnut } from "react-chartjs-2";

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarElement,
  Title,
  Tooltip,
  Legend,
  ArcElement,
);

export default function ExpenseBreakdownChart({
  chartData,
  recordCount,
}: {
  chartData: ChartData<"bar" | "doughnut">;
  recordCount: number;
}) {
  return (
    <div className="bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded-xl p-5 shadow-sm">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-[13px] font-bold text-[rgb(var(--color-text))] tracking-tight">
            Expense Breakdown by Category
          </h3>
          <p className="text-[10px] text-[rgb(var(--color-text-muted))] mt-0.5">
            Based on current filters · {recordCount} records
          </p>
        </div>
      </div>
      {chartData.labels?.length === 0 ? (
        <div className="flex items-center justify-center h-32 text-[rgb(var(--color-text-muted))] text-[13px]">
          No data to display
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-center">
          <div className="md:col-span-2 h-56">
            <Bar
              data={chartData as ChartData<"bar">}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                  legend: { display: false },
                  tooltip: {
                    callbacks: {
                      label: (ctx) => ` Rs. ${Number(ctx.raw).toLocaleString()}`,
                    },
                  },
                },
                scales: {
                  y: {
                    ticks: {
                      callback: (v) => `Rs. ${Number(v).toLocaleString()}`,
                      font: { size: 10 },
                    },
                    grid: { color: "rgba(0,0,0,0.05)" },
                  },
                  x: {
                    ticks: { font: { size: 10 } },
                    grid: { display: false },
                  },
                },
              }}
            />
          </div>
          <div className="h-52 flex items-center justify-center">
            <Doughnut
              data={chartData as ChartData<"doughnut">}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                  legend: {
                    position: "bottom",
                    labels: {
                      font: { size: 10 },
                      padding: 10,
                      boxWidth: 12,
                    },
                  },
                  tooltip: {
                    callbacks: {
                      label: (ctx) => ` Rs. ${Number(ctx.raw).toLocaleString()}`,
                    },
                  },
                },
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
