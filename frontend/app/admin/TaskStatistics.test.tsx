import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {StatisticsView} from './TaskStatistics';
afterEach(cleanup);
it('shows missing history as missing, counts historic evidence only and opens day details',()=>{
  const days=Array.from({length:28},(_,i)=>'2026-12-'+String(i+1).padStart(2,'0'));
  const report={today:days[27],days,children:[{id:'a',name:'Alex',days:days.map((day,i)=>({day,history:i===24?['Zähneputzen']:[],bonus:i===26?1:0,observed:i===26?{total:4,done:3,pending:1,excused:1,ratio:75,reliable:true,live:false,details:[{title:'Üben',status:'pending'}],extra:[],last:day+'T23:59:00Z'}:null}))}]};
  render(<StatisticsView report={report}/>);
  expect(screen.getByText('75%')).toBeTruthy();
  expect(screen.getByText('1✓')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Alex 25.12.: belegte Abschlüsse/}));
  expect(screen.getByText('Zähneputzen')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Alex 27.12.: 75 Prozent/}));
  expect(screen.getByText('Üben')).toBeTruthy();
  expect(screen.getByText(/Bonusaufgaben bestätigt: 1/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'28 Tage'}));
  expect(screen.getAllByRole('button',{name:/Alex \d/})).toHaveLength(28);
});
