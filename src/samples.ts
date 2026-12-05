const fcc = ['0 0 0', '0 .5 .5', '.5 0 .5', '.5 .5 0']
function cubic(symbol: string, a: number, sites: string[]) {
  return [symbol, '1', `${a} 0 0`, `0 ${a} 0`, `0 0 ${a}`, symbol, sites.length, 'Direct', ...sites, ''].join('\n')
}

export const samples = {
  water: { name: 'H2O.xyz', content: '3\nWater\nO 0 0 0\nH 0.9572 0 0\nH -0.23999 0.92663 0\n' },
  si: { name: 'Si.POSCAR', content: cubic('Si', 5.431, [...fcc, '.25 .25 .25', '.25 .75 .75', '.75 .25 .75', '.75 .75 .25']) },
  al: { name: 'Al.POSCAR', content: cubic('Al', 4.05, fcc) }
}
