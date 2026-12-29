import React from 'react';
import {
    BarChart,
    Bar,
    XAxis,
    YAxis,
    ResponsiveContainer,
    Tooltip,
    LabelList,
    CartesianGrid,
} from 'recharts';
import { useTranslation } from 'react-i18next';
import { WeeklyCompletion } from '../../entities/Metrics';

interface WeeklyCompletionChartProps {
    data: WeeklyCompletion[];
}

const WeeklyCompletionChart: React.FC<WeeklyCompletionChartProps> = ({
    data,
}) => {
    const { t } = useTranslation();

    const CustomTooltip = ({ active, payload }: any) => {
        if (active && payload && payload.length) {
            const data = payload[0].payload;
            return (
                <div className="bg-white dark:bg-gray-800 p-3 border border-gray-200 dark:border-gray-600 rounded-lg shadow-lg max-w-xs">
                    <p className="text-sm font-medium text-[color:var(--text)]">
                        {data.dayName}
                    </p>
                    <p className="text-sm text-[color:var(--muted)]">
                        {data.count}{' '}
                        {data.count === 1
                            ? t('tasks.taskCompleted')
                            : t('tasks.tasksCompleted')}
                    </p>
                </div>
            );
        }
        return null;
    };

    return (
        <div className="bg-white dark:bg-gray-900 rounded-lg shadow p-4">
            <h3 className="text-sm font-medium mb-2 text-[color:var(--text)]">
                {t('tasks.weeklyCompletions')}
            </h3>
            <div className="h-40">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                        data={data}
                        margin={{ top: 5, right: 5, left: 5, bottom: 5 }}
                    >
                        <CartesianGrid
                            strokeDasharray="3 3"
                            vertical={false}
                            stroke="var(--line)"
                        />
                        <XAxis
                            dataKey="dayName"
                            axisLine={false}
                            tickLine={false}
                            tick={{
                                fontSize: 10,
                                fill: 'var(--muted)',
                            }}
                        />
                        <YAxis
                            axisLine={false}
                            tickLine={false}
                            tick={{
                                fontSize: 10,
                                fill: 'var(--muted)',
                            }}
                            allowDecimals={false}
                            width={25}
                            domain={[0, 'dataMax']}
                        />
                        <Tooltip content={<CustomTooltip />} cursor={false} />
                        <Bar
                            dataKey="count"
                            fill="var(--primary)"
                            radius={[2, 2, 0, 0]}
                            activeBar={{
                                fill: 'var(--focus)',
                                stroke: 'var(--peach)',
                                strokeWidth: 2,
                            }}
                        >
                            <LabelList
                                dataKey="count"
                                position="center"
                                style={{
                                    fontSize: '12px',
                                    fontWeight: 'bold',
                                    fill: 'white',
                                }}
                                formatter={(value: number) =>
                                    value > 0 ? value : ''
                                }
                            />
                        </Bar>
                    </BarChart>
                </ResponsiveContainer>
            </div>
        </div>
    );
};

export default WeeklyCompletionChart;
