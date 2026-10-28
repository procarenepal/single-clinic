// Split out of hr/index.tsx so chart.js/react-chartjs-2 (the
// "vendor-charts" bundle, ~196KB) only downloads once the Payroll Reports
// tab is actually opened — this component is loaded via React.lazy, not
// imported statically by the page. Before this, the chart library loaded
// the instant the HR page opened even though Payroll Reports isn't the
// default tab (Staff Directory is).
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Title,
  Tooltip,
  Legend,
  type ChartData,
} from "chart.js";
import { Bar } from "react-chartjs-2";

ChartJS.register(CategoryScale, LinearScale, BarElement, Title, Tooltip, Legend);

export default function PayrollTrendChart({
  chartData,
}: {
  chartData: ChartData<"bar">;
}) {
  return (
    <div className="h-64 w-full">
      <Bar
        data={chartData}
        options={{
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
          },
          scales: {
            y: {
              beginAtZero: true,
              grid: { color: "rgba(0,0,0,0.05)" },
            },
            x: {
              grid: { display: false },
            },
          },
        }}
      />
    </div>
  );
}
