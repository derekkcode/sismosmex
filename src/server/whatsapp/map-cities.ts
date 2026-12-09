/**
 * CIUDADES QUE SE ROTULAN EN EL MAPA DEL REPORTE: las capitales de los estados y las ciudades más pobladas, que
 * cualquiera ubica. Las localidades pequeñas solo sirven para nombrar el lugar del sismo (location-names.ts).
 */

export interface MapCity {
  name: string;
  lat: number;
  lon: number;
}

export const MAP_CITIES: MapCity[] = [
  // Capitales de los estados
  { name: 'Ciudad de México', lat: 19.43, lon: -99.13 },
  { name: 'Aguascalientes', lat: 21.88, lon: -102.29 },
  { name: 'Mexicali', lat: 32.62, lon: -115.45 },
  { name: 'La Paz', lat: 24.14, lon: -110.31 },
  { name: 'Campeche', lat: 19.84, lon: -90.53 },
  { name: 'Saltillo', lat: 25.42, lon: -101.0 },
  { name: 'Colima', lat: 19.24, lon: -103.72 },
  { name: 'Tuxtla Gutiérrez', lat: 16.75, lon: -93.12 },
  { name: 'Chihuahua', lat: 28.63, lon: -106.09 },
  { name: 'Durango', lat: 24.02, lon: -104.66 },
  { name: 'Guanajuato', lat: 21.02, lon: -101.26 },
  { name: 'Chilpancingo', lat: 17.55, lon: -99.5 },
  { name: 'Pachuca', lat: 20.12, lon: -98.73 },
  { name: 'Guadalajara', lat: 20.67, lon: -103.35 },
  { name: 'Toluca', lat: 19.29, lon: -99.66 },
  { name: 'Morelia', lat: 19.7, lon: -101.19 },
  { name: 'Cuernavaca', lat: 18.92, lon: -99.23 },
  { name: 'Tepic', lat: 21.5, lon: -104.89 },
  { name: 'Monterrey', lat: 25.69, lon: -100.32 },
  { name: 'Oaxaca', lat: 17.07, lon: -96.72 },
  { name: 'Puebla', lat: 19.04, lon: -98.21 },
  { name: 'Querétaro', lat: 20.59, lon: -100.39 },
  { name: 'Chetumal', lat: 18.5, lon: -88.3 },
  { name: 'San Luis Potosí', lat: 22.15, lon: -100.98 },
  { name: 'Culiacán', lat: 24.8, lon: -107.39 },
  { name: 'Hermosillo', lat: 29.07, lon: -110.96 },
  { name: 'Villahermosa', lat: 17.99, lon: -92.93 },
  { name: 'Ciudad Victoria', lat: 23.74, lon: -99.15 },
  { name: 'Tlaxcala', lat: 19.32, lon: -98.24 },
  { name: 'Xalapa', lat: 19.54, lon: -96.91 },
  { name: 'Mérida', lat: 20.97, lon: -89.62 },
  { name: 'Zacatecas', lat: 22.77, lon: -102.58 },
  // Otras ciudades muy pobladas
  { name: 'Tijuana', lat: 32.51, lon: -117.04 },
  { name: 'Ciudad Juárez', lat: 31.69, lon: -106.42 },
  { name: 'León', lat: 21.12, lon: -101.68 },
  { name: 'Torreón', lat: 25.54, lon: -103.41 },
  { name: 'Acapulco', lat: 16.85, lon: -99.88 },
  { name: 'Cancún', lat: 21.16, lon: -86.85 },
  { name: 'Veracruz', lat: 19.17, lon: -96.13 },
  { name: 'Reynosa', lat: 26.09, lon: -98.28 },
  { name: 'Matamoros', lat: 25.87, lon: -97.5 },
  { name: 'Tampico', lat: 22.25, lon: -97.86 },
  { name: 'Mazatlán', lat: 23.25, lon: -106.41 },
  { name: 'Puerto Vallarta', lat: 20.65, lon: -105.23 },
  { name: 'Celaya', lat: 20.52, lon: -100.81 },
  { name: 'Irapuato', lat: 20.68, lon: -101.35 },
  { name: 'Ciudad de Guatemala', lat: 14.63, lon: -90.51 },
];
