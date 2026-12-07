import { Box, Typography } from '@mui/material';
import { parseComicPlot, plotCoordinates } from '../../../common/protocol/study-comic/plot.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { comicKeys as k } from './resource.js';

function tick(value: number) {
  return value !== 0 && (Math.abs(value) < 0.001 || Math.abs(value) >= 10000)
    ? value.toExponential(1) : String(Number(value.toPrecision(4)));
}

export function ComicPlotFigure({ value, page }: { value: unknown; page: number }) {
  const { t } = usePdfitI18n();
  const plot = parseComicPlot(value);
  if (!plot) return <Typography role="status" variant="body2">{t(k.invalidPlot)}</Typography>;
  const chart = plotCoordinates(plot);
  return <Box component="figure" data-comic-plot aria-label={plot.title}
    sx={{ m: 0, p: 1.5, minWidth: 0, color: 'text.primary', overflowWrap: 'anywhere' }}>
    <Typography component="figcaption" variant="subtitle2">{plot.title}</Typography>
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 14rem), 1fr))', gap: 1.5, my: 1 }}>
      {chart.series.map((series, index) => <Box key={series.name} sx={{ minWidth: 0 }}>
        <Typography variant="body2" component="strong">{series.name}</Typography>
        <Typography component="div" variant="caption">{plot.yLabel}</Typography>
        <svg viewBox="0 0 258 121" role="img" aria-label={series.name} style={{ display: 'block', width: '100%' }}>
          <desc>{plot.series[index]!.segments.map(segment => segment.map(point => '(' + point.join(', ') + ')').join(' ')).join(' / ')}</desc>
          <path d="M46 10V100H246" fill="none" stroke="currentColor"/>
          <g fill="currentColor" fontSize="10">
            <text x="42" y="19" textAnchor="end">{tick(chart.yMax)}</text><text x="42" y="99" textAnchor="end">{tick(chart.yMin)}</text>
            <text x="46" y="116">{tick(chart.xMin)}</text><text x="243" y="116" textAnchor="end">{tick(chart.xMax)}</text>
          </g>
          {series.segments.map(({ points }, i) => <g key={i}>
            <polyline points={points.map(point => point.x + ',' + point.y).join(' ')} fill="none" stroke="currentColor" strokeWidth="2.5"/>
            {points.map((point, j) => <Box component="circle" key={j} cx={point.x} cy={point.y} r={point.open ? 4 : 3}
              stroke="currentColor" strokeWidth="2" sx={theme => ({ fill: point.open ? theme.palette.background.paper : 'currentColor' })}/>)}
          </g>)}
        </svg>
        <Typography component="div" variant="caption" align="right">{plot.xLabel}</Typography>
      </Box>)}
    </Box>
    <Typography variant="body2">{plot.caption}</Typography>
    <Typography variant="caption" color="text.secondary">{t(plot.basis === 'example' ? k.examplePlotSource : k.plotSource, { page })}</Typography>
  </Box>;
}
