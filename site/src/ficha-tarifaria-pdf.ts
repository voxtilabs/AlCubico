import { cuentaConTelemetria, type TelemetriaOficina } from './telemetria-oficina';

export type CuentaFichaTarifaria = {
  accountId: string;
  name: string;
  address: string;
  meter: string;
  tariff: string;
};

const ancho = 595.2756;
const alto = 841.8898;
const margen = 42;
const contenido = ancho - 2 * margen;
const bordeDerecho = ancho - margen;
const anchoLecturas = 231;
const inicioTarifas = margen + anchoLecturas + 13;
const anchoTarifas = bordeDerecho - inicioTarifas;
const marca = '153750';
const tinta = '182C3C';
const secundario = '495F70';
const borde = '899FAE';
const franja = 'E8F0F5';

const chile = 'America/Santiago';
const fechaCalendario = /^\d{4}-\d{2}-\d{2}$/;
const periodoMensual = /^\d{4}-(0[1-9]|1[0-2])$/;
const fechaChile = new Intl.DateTimeFormat('es-CL', {
  timeZone: chile, day: '2-digit', month: '2-digit', year: 'numeric',
});
const horaChile = new Intl.DateTimeFormat('es-CL', {
  timeZone: chile, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const mesChile = new Intl.DateTimeFormat('es-CL', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const entero = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function limpiar(value: string | null | undefined) {
  return value?.trim().replace(/\s+/g, ' ').normalize('NFC') ?? '';
}

function montoValido(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e15;
}

function numero(value: number | null | undefined, formato = entero) {
  return montoValido(value) ? formato.format(value) : 'Sin datos';
}

function litros(value: number | null) {
  if (!montoValido(value)) return 'Sin datos';
  return `${numero(value, Number.isInteger(value) ? entero : decimal)} L`;
}

function fechaLocal(date: Date) {
  const parts = fechaChile.formatToParts(date);
  return ['day', 'month', 'year'].map(type => parts.find(part => part.type === type)?.value).join('-');
}

function fechaLectura(value: string | undefined) {
  const raw = limpiar(value);
  const calendarDay = raw.slice(0, 10);
  const midnight = new Date(`${calendarDay}T00:00:00Z`);
  if (!fechaCalendario.test(calendarDay) || !Number.isFinite(midnight.getTime())
      || midnight.toISOString().slice(0, 10) !== calendarDay) return 'Sin registro';
  const [year, month, day] = calendarDay.split('-');
  const localDay = `${day}-${month}-${year}`;
  if (raw === calendarDay) return localDay;

  const timestamp = raw.replace(' ', 'T');
  const horaLocal = /^\d{4}-\d{2}-\d{2}T(([01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/;
  const localTime = horaLocal.exec(timestamp);
  if (localTime) return `${localDay} a las ${localTime[1]}`;
  const reading = new Date(timestamp);
  if (!Number.isFinite(reading.getTime())) return 'Sin registro';
  return `${fechaLocal(reading)} a las ${horaChile.format(reading)}`;
}

function etiquetaMes(value: string) {
  if (!periodoMensual.test(value)) return 'Sin datos';
  const month = mesChile.format(new Date(`${value}-01T00:00:00Z`));
  return month[0].toLocaleUpperCase('es-CL') + month.slice(1);
}

function cobertura(covered: number, total: number) {
  if (!montoValido(covered)) return 'Sin registro de cobertura';
  if (montoValido(total)) return `${numero(covered)} de ${numero(total)} días con lecturas`;
  return `${numero(covered)} ${covered === 1 ? 'día' : 'días'} con lecturas`;
}

function capturas(valid: number, review: number) {
  const labels = [];
  if (montoValido(valid)) labels.push(`${numero(valid)} ${valid === 1 ? 'captura válida' : 'capturas válidas'}`);
  if (montoValido(review)) labels.push(`${numero(review)} en revisión`);
  return labels.join(' · ') || 'Sin registro de capturas';
}

function canalColor(hex: string) {
  return [0, 2, 4].map(start => (parseInt(hex.slice(start, start + 2), 16) / 255).toFixed(4)).join(' ');
}

const primerAnsi = 0x20;
const ultimoAnsi = 0xff;
const ansi = new Map(Array.from(
  new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 256 }, (_, byte) => byte)),
  (character, byte) => ({ character, byte }),
).filter(({ character, byte }) => byte >= primerAnsi && !/[\u007f-\u009f]/.test(character))
  .map(({ character, byte }) => [character, byte]));

function hexadecimal(value: number, digits: number) {
  return value.toString(16).padStart(digits, '0');
}

const mapaUnicode = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /AL3-WinAnsi-UCS def
/CMapType 2 def
1 begincodespacerange
<00> <ff>
endcodespacerange
2 beginbfrange
<20> <7e> <0020>
<a0> <ff> <00a0>
endbfrange
${[...ansi.values()].filter(byte => byte >= 0x80 && byte < 0xa0).length} beginbfchar
${[...ansi].filter(([, byte]) => byte >= 0x80 && byte < 0xa0)
    .map(([character, byte]) => `<${hexadecimal(byte, 2)}> <${hexadecimal(character.charCodeAt(0), 4)}>`).join('\n')}
endbfchar
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;

type Fuente = { archivo: string; nombre: string; caja: string; peso: number; anchoAusente: number; asta: number; anchos: number[] };

// Métricas hmtx de los subconjuntos TTF de Noto Sans 2.015 para los códigos WinAnsi 32–255.
const regular: Fuente = {
  archivo: 'AL3FichaSans-Regular.ttf', nombre: 'ALRREG+AL3FichaSans-Regular',
  caja: '-78 -242 1128 944', peso: 400, anchoAusente: 600, asta: 88,
  anchos: [
    260, 269, 408, 646, 572, 831, 732, 225, 300, 300, 551, 572, 268, 322, 268, 372,
    572, 572, 572, 572, 572, 572, 572, 572, 572, 572, 268, 268, 572, 572, 572, 434,
    899, 639, 650, 632, 730, 556, 519, 728, 741, 339, 273, 619, 524, 907, 760, 781,
    605, 781, 622, 549, 556, 731, 600, 930, 586, 566, 572, 329, 372, 329, 572, 444,
    281, 561, 615, 480, 615, 564, 344, 615, 618, 258, 258, 534, 258, 935, 618, 605,
    615, 615, 413, 479, 361, 618, 508, 786, 529, 510, 470, 380, 551, 380, 572, 376,
    572, 376, 250, 414, 416, 791, 512, 512, 418, 1177, 549, 310, 928, 376, 572, 376,
    376, 175, 175, 359, 359, 376, 500, 1000, 447, 773, 479, 310, 946, 376, 470, 566,
    260, 269, 572, 572, 572, 572, 551, 513, 580, 832, 357, 509, 572, 322, 832, 500,
    428, 572, 350, 350, 281, 623, 655, 268, 225, 350, 376, 509, 745, 771, 781, 434,
    639, 639, 639, 639, 639, 639, 881, 632, 556, 556, 556, 556, 339, 339, 339, 339,
    730, 760, 781, 781, 781, 781, 781, 572, 781, 731, 731, 731, 731, 566, 605, 631,
    561, 561, 561, 561, 561, 561, 864, 480, 564, 564, 564, 564, 258, 258, 258, 258,
    605, 618, 605, 605, 605, 605, 605, 572, 605, 618, 618, 618, 618, 510, 615, 510,
  ],
};

const negrita: Fuente = {
  archivo: 'AL3FichaSans-Bold.ttf', nombre: 'ALRBOL+AL3FichaSans-Bold',
  caja: '-74 -241 1250 934', peso: 700, anchoAusente: 589, asta: 151,
  anchos: [
    260, 282, 479, 646, 572, 902, 750, 266, 339, 339, 542, 572, 285, 320, 281, 415,
    572, 572, 572, 572, 572, 572, 572, 572, 572, 572, 281, 285, 572, 572, 572, 477,
    898, 692, 665, 642, 732, 560, 549, 724, 765, 389, 331, 664, 559, 943, 813, 791,
    621, 791, 656, 551, 577, 756, 650, 967, 670, 626, 579, 331, 415, 331, 572, 411,
    365, 599, 632, 516, 632, 597, 387, 632, 650, 299, 298, 620, 298, 975, 650, 625,
    632, 632, 447, 502, 434, 650, 571, 856, 578, 571, 493, 394, 551, 394, 572, 376,
    572, 376, 286, 517, 513, 855, 513, 519, 482, 1280, 551, 365, 973, 376, 579, 376,
    376, 217, 217, 445, 445, 376, 500, 1000, 485, 773, 502, 365, 978, 376, 493, 626,
    260, 286, 572, 572, 568, 572, 551, 486, 593, 832, 381, 614, 572, 320, 832, 500,
    424, 572, 379, 380, 365, 653, 648, 281, 263, 380, 386, 614, 830, 874, 845, 477,
    692, 692, 692, 692, 692, 692, 952, 642, 560, 560, 560, 560, 389, 389, 389, 389,
    732, 805, 791, 791, 791, 791, 791, 572, 791, 756, 756, 756, 756, 626, 628, 704,
    599, 599, 599, 599, 599, 599, 917, 516, 597, 597, 597, 597, 299, 299, 299, 299,
    627, 650, 625, 625, 625, 625, 625, 572, 619, 650, 650, 650, 650, 571, 632, 571,
  ],
};

function bytesAnsi(value: string) {
  return Array.from(value, character => ansi.get(character) ?? 0x3f);
}

type TextoOpciones = { color?: string; negrita?: boolean; derecha?: boolean; maximo?: number };

class Ficha {
  readonly comandos: string[] = [];

  texto(x: number, y: number, value: string, size: number, options: TextoOpciones = {}) {
    const { color = tinta, negrita: bold = false, derecha = false, maximo } = options;
    const fuente = bold ? negrita : regular;
    let bytes = bytesAnsi(value);
    const width = (text: number[]) => text.reduce((total, byte) => total + fuente.anchos[byte - primerAnsi], 0) * size / 1000;
    const initialWidth = width(bytes);
    if (maximo && initialWidth > maximo) {
      size = Math.max(8, size * maximo / initialWidth);
      if (width(bytes) > maximo) {
        const puntosSuspensivos = 0x85;
        let low = 0;
        let high = bytes.length;
        while (low + 1 < high) {
          const middle = Math.floor((low + high) / 2);
          if (width([...bytes.slice(0, middle), puntosSuspensivos]) <= maximo) low = middle;
          else high = middle;
        }
        bytes = [...bytes.slice(0, low), puntosSuspensivos];
      }
    }
    const left = derecha ? x - width(bytes) : x;
    const encoded = bytes.map(byte => hexadecimal(byte, 2)).join('');
    this.comandos.push(`BT /${bold ? 'F2' : 'F1'} ${size.toFixed(3)} Tf ${canalColor(color)} rg 1 0 0 1 ${left.toFixed(3)} ${y} Tm <${encoded}> Tj ET`);
  }

  linea(x1: number, y1: number, x2: number, y2: number) {
    this.comandos.push(`${canalColor(borde)} RG 0.65 w ${x1} ${y1} m ${x2} ${y2} l S`);
  }

  caja(x: number, bottom: number, width: number, height: number) {
    this.comandos.push(`${canalColor(borde)} RG 0.65 w ${x} ${bottom} ${width} ${height} re S`);
  }

  encabezado(x: number, top: number, width: number, label: string) {
    this.comandos.push(`${canalColor(franja)} rg ${x} ${top - 22} ${width} 22 re f`);
    this.texto(x + 8, top - 15, label, 9.8, { color: marca, negrita: true });
  }

  imagen(logo: Logo) {
    const width = 76;
    const height = width * logo.height / logo.width;
    this.comandos.push(`q ${width} 0 0 ${height} ${margen} ${778 - height / 2} cm /Logo Do Q`);
  }
}

type Logo = { width: number; height: number; alpha: Uint8Array<ArrayBuffer> };

async function leerLogo(url: string, canvas: HTMLCanvasElement, context: CanvasRenderingContext2D): Promise<Logo> {
  const image = new Image();
  image.src = url;
  await image.decode();
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let left = canvas.width;
  let right = 0;
  let top = canvas.height;
  let bottom = 0;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      if (pixels[(y * canvas.width + x) * 4 + 3] === 0) continue;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
    }
  }
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) throw new Error('El logo de AL3 no tiene contenido visible.');
  const alpha = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) alpha[y * width + x] = pixels[((top + y) * canvas.width + left + x) * 4 + 3];
  }
  return { width, height, alpha };
}

function dibujarFicha(ficha: Ficha, account: CuentaFichaTarifaria, data: TelemetriaOficina,
  tariff: NonNullable<TelemetriaOficina['tarifa']>, logo: Logo) {
  ficha.imagen(logo);
  ficha.texto(margen, 742, 'Detalle del servicio de agua', 17, { color: marca, negrita: true });
  ficha.texto(margen, 726, 'Documento informativo', 9.5, { color: secundario });
  const columnaCuenta = inicioTarifas + 68;
  const anchoCuenta = anchoTarifas - 68;
  ficha.encabezado(columnaCuenta, 799, anchoCuenta, 'N.º de cuenta');
  ficha.caja(columnaCuenta, 744, anchoCuenta, 55);
  ficha.texto(columnaCuenta + 8, 755, limpiar(account.accountId), 17,
    { color: marca, negrita: true, maximo: anchoCuenta - 16 });
  ficha.texto(bordeDerecho, 726, `Generado el ${fechaLocal(new Date())}`, 9.5, { color: secundario, derecha: true });

  ficha.encabezado(margen, 704, contenido, 'Datos del suministro');
  if (account.accountId === cuentaConTelemetria) {
    ficha.texto(bordeDerecho - 8, 689, 'Cuenta piloto', 9, { color: secundario, derecha: true });
  }
  const address = limpiar(account.address);
  const commune = limpiar(tariff.comuna);
  const soloComuna = Boolean(commune && (!address || address.toLocaleLowerCase('es-CL') === commune.toLocaleLowerCase('es-CL')));
  const clientFields = [
    [margen + 8, 667, 290, 'Titular del servicio', account.name],
    [columnaCuenta, 667, anchoTarifas - 78, 'Medidor', account.meter],
    [margen + 8, 640, 290, soloComuna ? 'Comuna' : 'Dirección del servicio', soloComuna ? commune : address],
    [columnaCuenta, 640, anchoTarifas - 78, 'Tipo de servicio', account.tariff],
  ] as const;
  for (const [x, y, width, label, value] of clientFields) {
    ficha.texto(x, y, label, 8.5, { color: secundario });
    ficha.texto(x, y - 13, limpiar(value) || 'Sin datos', 10.5, { negrita: true, maximo: width });
  }
  ficha.caja(margen, 617, contenido, 87);
  ficha.linea(inicioTarifas + 58, 617, inicioTarifas + 58, 682);

  const close = data.cierreMes;
  const amount = close.montoReferencialClp;
  const estimacion = montoValido(amount) ? `$${numero(amount)} CLP` : 'Pendiente';
  ficha.encabezado(margen, 594, contenido, 'Resumen del período');
  const third = contenido / 3;
  const summary = [
    ['Período de estimación', etiquetaMes(close.mes)],
    ['Consumo observado', litros(data.consumoObservadoLitros)],
    ['Estimación de cobro', estimacion],
  ];
  summary.forEach(([label, value], index) => {
    const x = margen + index * third;
    if (index > 0) ficha.linea(x, 505, x, 572);
    ficha.texto(x + 8, 553, label, 9, { color: secundario });
    ficha.texto(x + 8, 532, value, 13, { color: marca, negrita: true, maximo: third - 16 });
  });
  ficha.texto(margen + third + 8, 516, cobertura(data.diasConCobertura, data.diasPeriodo), 8.5,
    { color: secundario, maximo: third - 16 });
  ficha.caja(margen, 505, contenido, 89);

  dibujarMedidor(ficha, data, tariff);
  const bottom = dibujarHistorial(ficha, data.historial);
  const note = montoValido(amount) ? 'Importe referencial calculado con las lecturas disponibles.'
    : close.consumoProyectadoLitros == null ? 'Se requieren más días con lecturas válidas para estimar el cobro del mes.'
      : 'El monto estimado aún está por confirmar.';
  ficha.texto(margen, bottom - 22, 'Observación de la estimación', 9, { color: marca, negrita: true });
  ficha.texto(margen, bottom - 38, note, 9, { color: secundario });
  ficha.linea(margen, 61, bordeDerecho, 61);
  ficha.texto(margen, 45, 'AL3 · Oficina del cliente', 8.5, { color: secundario });
  ficha.texto(bordeDerecho, 45, 'Página 1 de 1', 8.5, { color: secundario, derecha: true });
}

function dibujarMedidor(ficha: Ficha, data: TelemetriaOficina, tariff: NonNullable<TelemetriaOficina['tarifa']>) {
  const top = 481;
  const bottom = 320;
  ficha.encabezado(margen, top, anchoLecturas, 'Lecturas del medidor');
  const readings = [
    ['Lectura acumulada', litros(data.lecturaAcumuladaLitros)],
    ['Última lectura válida', fechaLectura(data.ultimaLectura?.fecha)],
    ['Capturas del medidor', capturas(data.capturasValidas, data.capturasEnRevision)],
  ];
  readings.forEach(([label, value], index) => {
    const y = top - 22 - index * 45;
    ficha.linea(margen, y, margen + anchoLecturas, y);
    ficha.texto(margen + 8, y - 17, label, 9, { color: secundario });
    ficha.texto(margen + 8, y - 32, value, 10.5, { negrita: true, maximo: anchoLecturas - 16 });
  });
  ficha.caja(margen, bottom, anchoLecturas, top - bottom);

  ficha.encabezado(inicioTarifas, top, anchoTarifas, 'Detalle de tarifas de referencia');
  ficha.caja(inicioTarifas, bottom, anchoTarifas, top - bottom);
  ficha.linea(inicioTarifas, top - 22, bordeDerecho, top - 22);
  const period = tariff.periodo === 'no_punta' ? 'no punta' : limpiar(tariff.periodo);
  if (period) ficha.texto(inicioTarifas + 8, top - 39, `Período tarifario · ${period}`, 9, { color: secundario });
  const x = [inicioTarifas + 8, inicioTarifas + 135, bordeDerecho - 8];
  ['Concepto', 'Unidad', 'Valor'].forEach((label, index) => {
    ficha.texto(x[index], top - 61, label, 8.5, { color: marca, negrita: true, derecha: index === 2 });
  });
  const rates = [
    ['Cargo fijo mensual', 'CLP/mes', numero(tariff.cargoFijoClp)],
    ['Agua potable', 'CLP/m³', numero(tariff.aguaClpM3, decimal)],
    ['Alcantarillado', 'CLP/m³', numero(tariff.alcantarilladoClpM3, decimal)],
  ];
  rates.forEach(([label, unit, value], index) => {
    const y = top - 69 - index * 27;
    ficha.linea(inicioTarifas, y, bordeDerecho, y);
    ficha.texto(x[0], y - 17, label, 9.5);
    ficha.texto(x[1], y - 17, unit, 9.5);
    ficha.texto(x[2], y - 17, value, 9.5, { negrita: true, derecha: true, maximo: 66 });
  });
}

function dibujarHistorial(ficha: Ficha, history: TelemetriaOficina['historial']) {
  const top = 296;
  const latest = history
    .filter(day => fechaCalendario.test(day.fecha) && (day.validas > 0 || day.revision > 0 || day.litros !== null))
    .sort((left, right) => right.fecha.localeCompare(left.fecha))
    .slice(0, 3);
  if (!latest.length) return top;

  ficha.encabezado(margen, top, contenido, 'Últimos registros diarios');
  const columns = [
    [margen + 8, 'Fecha', false],
    [margen + 137, 'Consumo observado', false],
    [margen + 364, 'Capturas válidas', true],
    [bordeDerecho - 8, 'En revisión', true],
  ] as const;
  for (const [x, label, derecha] of columns) {
    ficha.texto(x, top - 37, label, 8.5, { color: marca, negrita: true, derecha });
  }
  latest.forEach((day, index) => {
    const y = top - 44 - index * 23;
    ficha.linea(margen, y, bordeDerecho, y);
    const values = [fechaLectura(day.fecha), litros(day.litros), numero(day.validas), numero(day.revision)];
    columns.forEach(([x, , derecha], col) => ficha.texto(x, y - 15, values[col], 9.5, { derecha, maximo: 118 }));
  });
  const bottom = top - 44 - latest.length * 23;
  ficha.caja(margen, bottom, contenido, top - bottom);
  return bottom;
}

async function cargarFuente(fuente: Fuente) {
  const response = await fetch(`${import.meta.env.BASE_URL}ficha-tarifaria/${fuente.archivo}`);
  if (!response.ok) throw new Error('No se pudo cargar la tipografía de la ficha.');
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength < 12 || new DataView(buffer).getUint32(0) !== 0x00010000) {
    throw new Error('No se pudo leer la tipografía de la ficha.');
  }
  return new Uint8Array(buffer);
}

function referenciaFuente(fuente: Fuente, descriptor: number) {
  return `/Type /Font /Subtype /TrueType /BaseFont /${fuente.nombre} /Encoding /WinAnsiEncoding /ToUnicode 10 0 R`
    + ` /FirstChar ${primerAnsi} /LastChar ${ultimoAnsi} /Widths [${fuente.anchos.join(' ')}] /FontDescriptor ${descriptor} 0 R`;
}

function descriptorFuente(fuente: Fuente, archivo: number) {
  return `/Type /FontDescriptor /FontName /${fuente.nombre} /FontFamily (AL3 Ficha Sans)`
    + ` /Flags 32 /FontWeight ${fuente.peso} /FontBBox [${fuente.caja}] /ItalicAngle 0 /Ascent 1069 /Descent -293 /CapHeight 714`
    + ` /StemV ${fuente.asta} /MissingWidth ${fuente.anchoAusente} /FontFile2 ${archivo} 0 R`;
}

function empaquetarPdf(ficha: Ficha, logo: Logo, fontRegular: Uint8Array<ArrayBuffer>, fontBold: Uint8Array<ArrayBuffer>) {
  const offsets = [0];
  const parts: BlobPart[] = [];
  const encoder = new TextEncoder();
  let length = 0;
  function append(value: string | Uint8Array<ArrayBuffer>) {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    parts.push(bytes);
    length += bytes.byteLength;
  }
  function object(value: string, stream?: Uint8Array<ArrayBuffer>) {
    const index = offsets.length;
    offsets.push(length);
    append(`${index} 0 obj\n`);
    if (stream) {
      append(`<< ${value} /Length ${stream.byteLength} >>\nstream\n`);
      append(stream);
      append('\nendstream\n');
    } else {
      append(`<< ${value} >>\n`);
    }
    append('endobj\n');
  }

  append('%PDF-1.4\n');
  append(new Uint8Array([37, 226, 227, 207, 211, 10]));
  object('/Type /Catalog /Pages 2 0 R /Lang (es-CL)');
  object('/Type /Pages /Count 1 /Kids [3 0 R]');
  object(`/Type /Page /Parent 2 0 R /MediaBox [0 0 ${ancho} ${alto}] /Contents 6 0 R`
    + ' /Resources << /Font << /F1 4 0 R /F2 5 0 R >> /XObject << /Logo 7 0 R >> >>');
  object(referenciaFuente(regular, 11));
  object(referenciaFuente(negrita, 13));
  object('', encoder.encode(ficha.comandos.join('\n')));
  // El índice único da al logo el color de la cabecera y la máscara conserva su alfa original.
  const image = `/Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /BitsPerComponent 8`;
  object(`${image} /ColorSpace [/Indexed /DeviceRGB 0 <${marca}>] /SMask 8 0 R`, new Uint8Array(logo.alpha.length));
  object(`${image} /ColorSpace /DeviceGray`, logo.alpha);
  object('/Title (Detalle del servicio de agua | AL3) /Author (AL3) /Creator (Portal de clientes AL3)'
    + ' /Subject (Referencia de tarifa y lecturas del medidor)');
  object('', encoder.encode(mapaUnicode));
  object(descriptorFuente(regular, 12));
  object(`/Length1 ${fontRegular.byteLength}`, fontRegular);
  object(descriptorFuente(negrita, 14));
  object(`/Length1 ${fontBold.byteLength}`, fontBold);
  const xref = length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  offsets.slice(1).forEach(offset => append(`${offset.toString().padStart(10, '0')} 00000 n \n`));
  append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 9 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

export async function crearFichaTarifaria(account: CuentaFichaTarifaria, data: TelemetriaOficina, logoUrl: string): Promise<Blob> {
  if (!limpiar(account.accountId) || account.accountId !== data.accountId || !data.tarifa) {
    throw new Error('No hay una tarifa disponible para esta cuenta.');
  }
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Este navegador no pudo preparar el logo de AL3.');
  const [logo, fontRegular, fontBold] = await Promise.all([
    leerLogo(logoUrl, canvas, context), cargarFuente(regular), cargarFuente(negrita),
  ]);
  const ficha = new Ficha();
  dibujarFicha(ficha, account, data, data.tarifa, logo);
  return empaquetarPdf(ficha, logo, fontRegular, fontBold);
}
