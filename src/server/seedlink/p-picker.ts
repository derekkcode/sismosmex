/**
 * LECTURA AUTOMÁTICA DE LA LLEGADA P POR EL CRITERIO DE INFORMACIÓN DE AKAIKE (MAEDA, 1985)
 *
 * El registro se parte en dos tramos (ruido y señal) y cada punto de corte k recibe
 * AIC(k) = k·ln(var(x[0..k])) + (n - k)·ln(var(x[k..n])): el mínimo es el corte que mejor separa dos procesos distintos, es
 * decir, el arribo. A diferencia del cruce de un umbral no llega tarde en los arribos emergentes ni depende de un nivel fijo.
 */

/**
 * Índice de la primera muestra de la señal, o -1 si el registro es demasiado corto.
 * @param x Registro filtrado que contiene el ruido previo y el inicio de la señal
 * @param margin Muestras mínimas de cada tramo: con menos, la varianza no es representativa
 */
export function aicOnsetIndex(x: ArrayLike<number>, margin: number): number {
  const n = x.length;
  if (n < margin * 2 + 1) return -1;
  let total = 0;
  let totalSq = 0;
  for (let i = 0; i < n; i++) {
    total += x[i];
    totalSq += x[i] * x[i];
  }
  // Piso relativo: un tramo idéntico a cero (canal digital en reposo) no debe dar una varianza nula
  const floor = Math.max(Number.MIN_VALUE, (totalSq / n) * 1e-12);
  let sum = 0;
  let sumSq = 0;
  let best = Number.POSITIVE_INFINITY;
  let bestIndex = -1;
  for (let k = 1; k <= n - margin; k++) {
    sum += x[k - 1];
    sumSq += x[k - 1] * x[k - 1];
    if (k < margin) continue;
    const m = n - k;
    const before = Math.max(floor, sumSq / k - (sum / k) ** 2);
    const after = Math.max(floor, (totalSq - sumSq) / m - ((total - sum) / m) ** 2);
    const aic = k * Math.log(before) + m * Math.log(after);
    if (aic < best) {
      best = aic;
      bestIndex = k;
    }
  }
  return bestIndex;
}
