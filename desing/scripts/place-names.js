/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Nombre del lugar de un epicentro: la distancia y el rumbo desde la localidad de referencia más cercana ("34 km al
 * Suroeste de León, Nicaragua"). Lo comparten el monitor y el servidor, para que el mapa, el panel, el narrador y los
 * reportes digan siempre el mismo lugar real, también fuera de México.
 */

// En México va el estado; fuera, el país (en EE. UU., el estado y el país)
const MX = (state) => state;
const PLACE_LIST = [
  // Guerrero
  ['Acapulco', MX('Guerrero'), 16.85, -99.90], ['Ometepec', MX('Guerrero'), 16.68, -98.40], ['Coyuca de Benítez', MX('Guerrero'), 17.01, -100.08],
  ['San Marcos', MX('Guerrero'), 16.79, -99.39], ['Zihuatanejo', MX('Guerrero'), 17.64, -101.55], ['Petatlán', MX('Guerrero'), 17.53, -101.27],
  ['Chilpancingo', MX('Guerrero'), 17.55, -99.50], ['Iguala', MX('Guerrero'), 18.35, -99.54], ['Taxco', MX('Guerrero'), 18.56, -99.60],
  ['Tlapa de Comonfort', MX('Guerrero'), 17.55, -98.58], ['Copala', MX('Guerrero'), 16.61, -98.98], ['Marquelia', MX('Guerrero'), 16.58, -98.82],
  ['Cruz Grande', MX('Guerrero'), 16.72, -99.12], ['Técpan de Galeana', MX('Guerrero'), 17.22, -100.63], ['Atoyac de Álvarez', MX('Guerrero'), 17.21, -100.43],
  ['La Unión', MX('Guerrero'), 17.98, -101.80], ['Ciudad Altamirano', MX('Guerrero'), 18.36, -100.67], ['Arcelia', MX('Guerrero'), 18.32, -100.28],
  ['Zumpango del Río', MX('Guerrero'), 17.65, -99.53], ['Huitzuco', MX('Guerrero'), 18.30, -99.35],
  // Oaxaca
  ['Pinotepa Nacional', MX('Oaxaca'), 16.34, -98.05], ['Puerto Escondido', MX('Oaxaca'), 15.86, -97.07], ['Huatulco', MX('Oaxaca'), 15.76, -96.13],
  ['Salina Cruz', MX('Oaxaca'), 16.18, -95.20], ['Matías Romero', MX('Oaxaca'), 16.87, -95.04], ['Oaxaca de Juárez', MX('Oaxaca'), 17.06, -96.72],
  ['Miahuatlán', MX('Oaxaca'), 16.33, -96.59], ['Juchitán', MX('Oaxaca'), 16.43, -95.02], ['Tehuantepec', MX('Oaxaca'), 16.32, -95.24],
  ['Pochutla', MX('Oaxaca'), 15.74, -96.47], ['Jamiltepec', MX('Oaxaca'), 16.28, -97.82], ['Putla', MX('Oaxaca'), 17.03, -97.93],
  ['Huajuapan de León', MX('Oaxaca'), 17.80, -97.78], ['Tuxtepec', MX('Oaxaca'), 18.09, -96.12], ['Ciudad Ixtepec', MX('Oaxaca'), 16.56, -95.10],
  ['Río Grande', MX('Oaxaca'), 16.01, -97.43], ['Tlaxiaco', MX('Oaxaca'), 17.27, -97.68], ['Ejutla', MX('Oaxaca'), 16.57, -96.73],
  // Chiapas
  ['Tonalá', MX('Chiapas'), 16.09, -93.75], ['Pijijiapan', MX('Chiapas'), 15.69, -93.21], ['Mapastepec', MX('Chiapas'), 15.43, -92.90],
  ['Ciudad Hidalgo', MX('Chiapas'), 14.68, -92.15], ['Tuxtla Gutiérrez', MX('Chiapas'), 16.75, -93.11], ['Tapachula', MX('Chiapas'), 14.91, -92.26],
  ['Huixtla', MX('Chiapas'), 15.14, -92.47], ['Escuintla', MX('Chiapas'), 15.32, -92.66], ['Arriaga', MX('Chiapas'), 16.24, -93.90],
  ['Cintalapa', MX('Chiapas'), 16.69, -93.72], ['San Cristóbal de las Casas', MX('Chiapas'), 16.74, -92.64], ['Comitán', MX('Chiapas'), 16.25, -92.13],
  ['Palenque', MX('Chiapas'), 17.51, -91.98], ['Pichucalco', MX('Chiapas'), 17.51, -93.12], ['Frontera Comalapa', MX('Chiapas'), 15.66, -92.14],
  ['Motozintla', MX('Chiapas'), 15.37, -92.25], ['Ocosingo', MX('Chiapas'), 16.91, -92.10], ['Puerto Madero', MX('Chiapas'), 14.72, -92.42],
  // Michoacán, Colima, Jalisco y Nayarit
  ['Coalcomán', MX('Michoacán'), 18.78, -103.16], ['Aquila', MX('Michoacán'), 18.60, -103.50], ['Lázaro Cárdenas', MX('Michoacán'), 17.96, -102.20],
  ['Playa Azul', MX('Michoacán'), 17.98, -102.35], ['Morelia', MX('Michoacán'), 19.70, -101.19], ['Uruapan', MX('Michoacán'), 19.42, -102.06],
  ['Apatzingán', MX('Michoacán'), 19.09, -102.35], ['Huetamo', MX('Michoacán'), 18.63, -100.90], ['Zitácuaro', MX('Michoacán'), 19.44, -100.36],
  ['Zamora', MX('Michoacán'), 19.98, -102.28], ['Maruata', MX('Michoacán'), 18.27, -103.35],
  ['Tecomán', MX('Colima'), 18.91, -103.87], ['Manzanillo', MX('Colima'), 19.05, -104.31], ['Colima', MX('Colima'), 19.24, -103.72],
  ['Isla Socorro', MX('Colima'), 18.79, -110.97], ['Isla Clarión', MX('Colima'), 18.36, -114.72],
  ['Cihuatlán', MX('Jalisco'), 19.23, -104.57], ['Puerto Vallarta', MX('Jalisco'), 20.65, -105.23], ['Autlán de Navarro', MX('Jalisco'), 19.77, -104.36],
  ['Guadalajara', MX('Jalisco'), 20.67, -103.35], ['Tomatlán', MX('Jalisco'), 19.93, -105.25], ['Ciudad Guzmán', MX('Jalisco'), 19.70, -103.46],
  ['Lagos de Moreno', MX('Jalisco'), 21.36, -101.93], ['Chamela', MX('Jalisco'), 19.53, -105.07],
  ['Tepic', MX('Nayarit'), 21.50, -104.89], ['San Blas', MX('Nayarit'), 21.54, -105.29], ['Islas Marías', MX('Nayarit'), 21.64, -106.54],
  // Centro del país
  ['Chiautla de Tapia', MX('Puebla'), 18.30, -98.60], ['Izúcar de Matamoros', MX('Puebla'), 18.60, -98.47], ['Puebla', MX('Puebla'), 19.04, -98.20],
  ['Tehuacán', MX('Puebla'), 18.46, -97.39], ['Teziutlán', MX('Puebla'), 19.82, -97.36], ['Acatlán de Osorio', MX('Puebla'), 18.20, -98.05],
  ['Cuernavaca', MX('Morelos'), 18.92, -99.23], ['Cuautla', MX('Morelos'), 18.81, -98.95], ['Jojutla', MX('Morelos'), 18.61, -99.18],
  ['Ciudad de México', MX('Ciudad de México'), 19.43, -99.13], ['Toluca', MX('Estado de México'), 19.29, -99.65],
  ['Valle de Bravo', MX('Estado de México'), 19.19, -100.13], ['Tejupilco', MX('Estado de México'), 18.91, -100.15],
  ['Pachuca', MX('Hidalgo'), 20.12, -98.73], ['Tlaxcala', MX('Tlaxcala'), 19.32, -98.24], ['Querétaro', MX('Querétaro'), 20.59, -100.39],
  ['Guanajuato', MX('Guanajuato'), 21.02, -101.26], ['León', MX('Guanajuato'), 21.12, -101.68], ['Celaya', MX('Guanajuato'), 20.52, -100.81],
  ['San Luis Potosí', MX('San Luis Potosí'), 22.15, -100.98], ['Ciudad Valles', MX('San Luis Potosí'), 21.99, -99.01],
  ['Aguascalientes', MX('Aguascalientes'), 21.88, -102.29], ['Zacatecas', MX('Zacatecas'), 22.77, -102.58], ['Fresnillo', MX('Zacatecas'), 23.17, -102.87],
  // Golfo de México y península de Yucatán
  ['Coatzacoalcos', MX('Veracruz'), 18.15, -94.45], ['Veracruz', MX('Veracruz'), 19.18, -96.14], ['Xalapa', MX('Veracruz'), 19.54, -96.91],
  ['Minatitlán', MX('Veracruz'), 17.99, -94.55], ['Orizaba', MX('Veracruz'), 18.85, -97.10], ['Córdoba', MX('Veracruz'), 18.88, -96.93],
  ['Poza Rica', MX('Veracruz'), 20.53, -97.46], ['Tuxpan', MX('Veracruz'), 20.96, -97.40], ['Acayucan', MX('Veracruz'), 17.95, -94.91],
  ['San Andrés Tuxtla', MX('Veracruz'), 18.45, -95.21], ['Sayula de Alemán', MX('Veracruz'), 17.88, -94.96], ['Las Choapas', MX('Veracruz'), 17.91, -94.10],
  ['Pánuco', MX('Veracruz'), 22.05, -98.18],
  ['Villahermosa', MX('Tabasco'), 17.99, -92.93], ['Cárdenas', MX('Tabasco'), 18.00, -93.38], ['Tenosique', MX('Tabasco'), 17.47, -91.42],
  ['Frontera', MX('Tabasco'), 18.53, -92.65],
  ['Campeche', MX('Campeche'), 19.84, -90.53], ['Ciudad del Carmen', MX('Campeche'), 18.65, -91.83], ['Escárcega', MX('Campeche'), 18.61, -90.74],
  ['Xpujil', MX('Campeche'), 18.51, -89.39],
  ['Mérida', MX('Yucatán'), 20.97, -89.62], ['Valladolid', MX('Yucatán'), 20.69, -88.20], ['Progreso', MX('Yucatán'), 21.28, -89.66],
  ['Chetumal', MX('Quintana Roo'), 18.50, -88.30], ['Cancún', MX('Quintana Roo'), 21.16, -86.85], ['Cozumel', MX('Quintana Roo'), 20.51, -86.95],
  ['Felipe Carrillo Puerto', MX('Quintana Roo'), 19.58, -88.05],
  // Noroeste: las Bajas Californias, Sonora y Sinaloa
  ['Mexicali', MX('Baja California'), 32.65, -115.46], ['Tijuana', MX('Baja California'), 32.51, -117.04], ['Ensenada', MX('Baja California'), 31.87, -116.60],
  ['San Felipe', MX('Baja California'), 31.02, -114.84], ['San Quintín', MX('Baja California'), 30.56, -115.94],
  ['Bahía de los Ángeles', MX('Baja California'), 28.95, -113.56], ['Isla Guadalupe', MX('Baja California'), 29.03, -118.28],
  ['Loreto', MX('Baja California Sur'), 26.01, -111.35], ['Santa Rosalía', MX('Baja California Sur'), 27.34, -112.26],
  ['La Paz', MX('Baja California Sur'), 24.14, -110.31], ['Cabo San Lucas', MX('Baja California Sur'), 22.89, -109.92],
  ['San José del Cabo', MX('Baja California Sur'), 23.06, -109.70], ['Ciudad Constitución', MX('Baja California Sur'), 25.03, -111.67],
  ['Mulegé', MX('Baja California Sur'), 26.89, -111.98], ['Guerrero Negro', MX('Baja California Sur'), 27.96, -114.06],
  ['Todos Santos', MX('Baja California Sur'), 23.45, -110.22],
  ['Hermosillo', MX('Sonora'), 29.07, -110.96], ['Guaymas', MX('Sonora'), 27.92, -110.90], ['Ciudad Obregón', MX('Sonora'), 27.48, -109.93],
  ['Navojoa', MX('Sonora'), 27.08, -109.44], ['Puerto Peñasco', MX('Sonora'), 31.32, -113.54], ['San Luis Río Colorado', MX('Sonora'), 32.46, -114.77],
  ['Nogales', MX('Sonora'), 31.31, -110.94], ['Agua Prieta', MX('Sonora'), 31.33, -109.55], ['Bahía de Kino', MX('Sonora'), 28.82, -111.94],
  ['Caborca', MX('Sonora'), 30.72, -112.16],
  ['Culiacán', MX('Sinaloa'), 24.80, -107.39], ['Mazatlán', MX('Sinaloa'), 23.25, -106.41], ['Los Mochis', MX('Sinaloa'), 25.79, -108.99],
  ['Guasave', MX('Sinaloa'), 25.57, -108.47], ['Escuinapa', MX('Sinaloa'), 22.83, -105.78],
  // Norte y noreste
  ['Chihuahua', MX('Chihuahua'), 28.63, -106.09], ['Ciudad Juárez', MX('Chihuahua'), 31.69, -106.42], ['Delicias', MX('Chihuahua'), 28.19, -105.47],
  ['Hidalgo del Parral', MX('Chihuahua'), 26.93, -105.66], ['Nuevo Casas Grandes', MX('Chihuahua'), 30.42, -107.91], ['Ojinaga', MX('Chihuahua'), 29.56, -104.41],
  ['Cuauhtémoc', MX('Chihuahua'), 28.41, -106.87],
  ['Durango', MX('Durango'), 24.02, -104.66], ['Gómez Palacio', MX('Durango'), 25.57, -103.50], ['Santiago Papasquiaro', MX('Durango'), 25.04, -105.42],
  ['Saltillo', MX('Coahuila'), 25.42, -101.00], ['Torreón', MX('Coahuila'), 25.54, -103.41], ['Monclova', MX('Coahuila'), 26.91, -101.42],
  ['Piedras Negras', MX('Coahuila'), 28.70, -100.52], ['Ciudad Acuña', MX('Coahuila'), 29.32, -100.93],
  ['Monterrey', MX('Nuevo León'), 25.69, -100.32], ['Linares', MX('Nuevo León'), 24.86, -99.57],
  ['Ciudad Victoria', MX('Tamaulipas'), 23.74, -99.15], ['Tampico', MX('Tamaulipas'), 22.25, -97.86], ['Reynosa', MX('Tamaulipas'), 26.09, -98.28],
  ['Matamoros', MX('Tamaulipas'), 25.87, -97.50], ['Nuevo Laredo', MX('Tamaulipas'), 27.48, -99.52], ['Soto la Marina', MX('Tamaulipas'), 23.77, -98.21],
  // Guatemala
  ['Ciudad de Guatemala', 'Guatemala', 14.63, -90.51], ['Quetzaltenango', 'Guatemala', 14.83, -91.52], ['Huehuetenango', 'Guatemala', 15.32, -91.47],
  ['San Marcos', 'Guatemala', 14.96, -91.80], ['Retalhuleu', 'Guatemala', 14.53, -91.68], ['Escuintla', 'Guatemala', 14.30, -90.79],
  ['Cobán', 'Guatemala', 15.47, -90.37], ['Puerto Barrios', 'Guatemala', 15.73, -88.60], ['Flores', 'Guatemala', 16.92, -89.89],
  ['Mazatenango', 'Guatemala', 14.53, -91.50], ['Puerto San José', 'Guatemala', 13.93, -90.82], ['Champerico', 'Guatemala', 14.30, -91.91],
  ['Coatepeque', 'Guatemala', 14.70, -91.86], ['Chiquimula', 'Guatemala', 14.80, -89.54], ['Jutiapa', 'Guatemala', 14.29, -89.90],
  ['Zacapa', 'Guatemala', 14.97, -89.53], ['Antigua Guatemala', 'Guatemala', 14.56, -90.73], ['Sololá', 'Guatemala', 14.77, -91.18],
  ['Cuilapa', 'Guatemala', 14.28, -90.30], ['Salamá', 'Guatemala', 15.10, -90.32], ['Santa Cruz del Quiché', 'Guatemala', 15.03, -91.15],
  ['Esquipulas', 'Guatemala', 14.56, -89.35], ['Poptún', 'Guatemala', 16.33, -89.42],
  // Belice
  ['Belmopán', 'Belice', 17.25, -88.77], ['Ciudad de Belice', 'Belice', 17.50, -88.20], ['Dangriga', 'Belice', 16.97, -88.22],
  ['Punta Gorda', 'Belice', 16.10, -88.81], ['Orange Walk', 'Belice', 18.08, -88.56], ['San Ignacio', 'Belice', 17.16, -89.07],
  ['Corozal', 'Belice', 18.39, -88.39],
  // El Salvador
  ['San Salvador', 'El Salvador', 13.69, -89.19], ['Santa Ana', 'El Salvador', 13.99, -89.55], ['San Miguel', 'El Salvador', 13.48, -88.18],
  ['Usulután', 'El Salvador', 13.35, -88.45], ['Ahuachapán', 'El Salvador', 13.92, -89.84], ['Sonsonate', 'El Salvador', 13.72, -89.72],
  ['La Unión', 'El Salvador', 13.33, -87.84], ['Chalatenango', 'El Salvador', 14.04, -88.93], ['San Vicente', 'El Salvador', 13.64, -88.78],
  ['La Libertad', 'El Salvador', 13.49, -89.32], ['Acajutla', 'El Salvador', 13.59, -89.83], ['Zacatecoluca', 'El Salvador', 13.51, -88.87],
  ['San Francisco Gotera', 'El Salvador', 13.70, -88.10], ['Puerto El Triunfo', 'El Salvador', 13.28, -88.55], ['Metapán', 'El Salvador', 14.33, -89.45],
  ['Sensuntepeque', 'El Salvador', 13.88, -88.63],
  // Honduras
  ['Tegucigalpa', 'Honduras', 14.08, -87.21], ['San Pedro Sula', 'Honduras', 15.50, -88.02], ['La Ceiba', 'Honduras', 15.78, -86.79],
  ['Comayagua', 'Honduras', 14.45, -87.64], ['Choluteca', 'Honduras', 13.30, -87.19], ['Roatán', 'Honduras', 16.32, -86.53],
  ['Santa Bárbara', 'Honduras', 14.92, -88.24], ['Copán Ruinas', 'Honduras', 14.84, -89.16], ['Juticalpa', 'Honduras', 14.66, -86.22],
  ['Nacaome', 'Honduras', 13.53, -87.49], ['Trujillo', 'Honduras', 15.92, -85.95], ['Puerto Cortés', 'Honduras', 15.84, -87.94],
  ['Tela', 'Honduras', 15.78, -87.46], ['Danlí', 'Honduras', 14.03, -86.58], ['Siguatepeque', 'Honduras', 14.60, -87.83],
  ['Santa Rosa de Copán', 'Honduras', 14.77, -88.78], ['Gracias', 'Honduras', 14.59, -88.58], ['La Esperanza', 'Honduras', 14.31, -88.18],
  ['Puerto Lempira', 'Honduras', 15.27, -83.77], ['San Lorenzo', 'Honduras', 13.42, -87.45], ['Amapala', 'Honduras', 13.29, -87.65],
  ['Olanchito', 'Honduras', 15.48, -86.57], ['Brus Laguna', 'Honduras', 15.76, -84.54], ['Guanaja', 'Honduras', 16.45, -85.90],
  ['Yoro', 'Honduras', 15.14, -87.13],
  // Nicaragua
  ['Managua', 'Nicaragua', 12.13, -86.25], ['León', 'Nicaragua', 12.43, -86.88], ['Chinandega', 'Nicaragua', 12.63, -87.13],
  ['Corinto', 'Nicaragua', 12.48, -87.17], ['Puerto Sandino', 'Nicaragua', 12.18, -86.76], ['Masachapa', 'Nicaragua', 11.79, -86.52],
  ['Masaya', 'Nicaragua', 11.97, -86.10], ['Granada', 'Nicaragua', 11.93, -85.96], ['Jinotepe', 'Nicaragua', 11.85, -86.20],
  ['Rivas', 'Nicaragua', 11.44, -85.83], ['San Juan del Sur', 'Nicaragua', 11.25, -85.87], ['Matagalpa', 'Nicaragua', 12.93, -85.92],
  ['Estelí', 'Nicaragua', 13.09, -86.35], ['Ocotal', 'Nicaragua', 13.63, -86.48], ['Somoto', 'Nicaragua', 13.48, -86.58],
  ['Jinotega', 'Nicaragua', 13.09, -86.00], ['Juigalpa', 'Nicaragua', 12.11, -85.36], ['Boaco', 'Nicaragua', 12.47, -85.66],
  ['San Carlos', 'Nicaragua', 11.12, -84.78], ['Bluefields', 'Nicaragua', 12.01, -83.76], ['Puerto Cabezas', 'Nicaragua', 14.03, -83.39],
  ['Siuna', 'Nicaragua', 13.73, -84.78], ['El Rama', 'Nicaragua', 12.16, -84.22], ['Somotillo', 'Nicaragua', 13.04, -86.91],
  ['El Viejo', 'Nicaragua', 12.66, -87.17], ['Nagarote', 'Nicaragua', 12.27, -86.57], ['Moyogalpa', 'Nicaragua', 11.54, -85.70],
  ['Potosí', 'Nicaragua', 12.97, -87.50],
  // Costa Rica
  ['San José', 'Costa Rica', 9.93, -84.08], ['Alajuela', 'Costa Rica', 10.02, -84.21], ['Cartago', 'Costa Rica', 9.86, -83.92],
  ['Heredia', 'Costa Rica', 10.00, -84.12], ['Liberia', 'Costa Rica', 10.63, -85.44], ['Nicoya', 'Costa Rica', 10.15, -85.45],
  ['Santa Cruz', 'Costa Rica', 10.26, -85.59], ['Puntarenas', 'Costa Rica', 9.98, -84.83], ['Jacó', 'Costa Rica', 9.61, -84.63],
  ['Quepos', 'Costa Rica', 9.43, -84.16], ['Golfito', 'Costa Rica', 8.64, -83.18], ['Ciudad Neily', 'Costa Rica', 8.65, -82.94],
  ['San Isidro de El General', 'Costa Rica', 9.37, -83.70], ['Limón', 'Costa Rica', 9.99, -83.03], ['Guápiles', 'Costa Rica', 10.21, -83.79],
  ['Ciudad Quesada', 'Costa Rica', 10.32, -84.43], ['Upala', 'Costa Rica', 10.90, -85.02], ['La Cruz', 'Costa Rica', 11.07, -85.63],
  ['Tamarindo', 'Costa Rica', 10.30, -85.84], ['Sámara', 'Costa Rica', 9.88, -85.53], ['Uvita', 'Costa Rica', 9.16, -83.74],
  ['Puerto Jiménez', 'Costa Rica', 8.53, -83.30], ['Cahuita', 'Costa Rica', 9.74, -82.84], ['Isla del Coco', 'Costa Rica', 5.53, -87.06],
  // Panamá
  ['Ciudad de Panamá', 'Panamá', 8.98, -79.52], ['Colón', 'Panamá', 9.36, -79.90], ['David', 'Panamá', 8.43, -82.43],
  ['Puerto Armuelles', 'Panamá', 8.28, -82.86], ['Boquete', 'Panamá', 8.78, -82.44], ['Bocas del Toro', 'Panamá', 9.34, -82.24],
  ['Changuinola', 'Panamá', 9.43, -82.52], ['Santiago de Veraguas', 'Panamá', 8.10, -80.98], ['Chitré', 'Panamá', 7.96, -80.43],
  ['Las Tablas', 'Panamá', 7.77, -80.27], ['Penonomé', 'Panamá', 8.52, -80.36], ['Soná', 'Panamá', 8.01, -81.32],
  ['Tonosí', 'Panamá', 7.40, -80.45], ['Pedasí', 'Panamá', 7.53, -80.03], ['La Palma', 'Panamá', 8.40, -78.14],
  ['Yaviza', 'Panamá', 8.16, -77.69], ['Isla de Coiba', 'Panamá', 7.47, -81.77],
  // Estados Unidos, junto a la frontera
  ['San Diego', 'California, EE. UU.', 32.72, -117.16], ['Los Ángeles', 'California, EE. UU.', 34.05, -118.24],
  ['El Centro', 'California, EE. UU.', 32.79, -115.56], ['Palm Springs', 'California, EE. UU.', 33.83, -116.55],
  ['Yuma', 'Arizona, EE. UU.', 32.69, -114.62], ['Phoenix', 'Arizona, EE. UU.', 33.45, -112.07], ['Tucson', 'Arizona, EE. UU.', 32.22, -110.97],
  ['El Paso', 'Texas, EE. UU.', 31.76, -106.49], ['San Antonio', 'Texas, EE. UU.', 29.42, -98.49], ['Laredo', 'Texas, EE. UU.', 27.51, -99.51],
  ['Brownsville', 'Texas, EE. UU.', 25.90, -97.50], ['Corpus Christi', 'Texas, EE. UU.', 27.80, -97.40], ['Houston', 'Texas, EE. UU.', 29.76, -95.37],
  // El Caribe
  ['La Habana', 'Cuba', 23.11, -82.37], ['Pinar del Río', 'Cuba', 22.42, -83.70], ['Santiago de Cuba', 'Cuba', 20.02, -75.82],
  ['George Town', 'Islas Caimán', 19.29, -81.38], ['Kingston', 'Jamaica', 17.97, -76.79], ['Puerto Príncipe', 'Haití', 18.59, -72.31],
  ['Santo Domingo', 'República Dominicana', 18.49, -69.93], ['San Juan', 'Puerto Rico', 18.47, -66.11],
  // Colombia, Ecuador e islas del Pacífico
  ['Bogotá', 'Colombia', 4.71, -74.07], ['Medellín', 'Colombia', 6.25, -75.56], ['Cali', 'Colombia', 3.45, -76.53],
  ['Buenaventura', 'Colombia', 3.88, -77.03], ['Tumaco', 'Colombia', 1.81, -78.76], ['Quito', 'Ecuador', -0.18, -78.47],
  ['Guayaquil', 'Ecuador', -2.19, -79.89], ['Esmeraldas', 'Ecuador', 0.96, -79.65], ['Manta', 'Ecuador', -0.95, -80.73],
  ['Puerto Ayora', 'Galápagos, Ecuador', -0.74, -90.31], ['Isla Clipperton', 'Francia', 10.30, -109.22],
];

/** Localidades de referencia: { name, state (estado en México; país fuera), lat, lon } */
export const REFERENCE_PLACES = PLACE_LIST.map(([name, state, lat, lon]) => ({ name, state, lat, lon }));

// Hasta esta distancia el epicentro está "cerca" de la localidad
const NEAR_KM = 8;
const DIRECTIONS = ['Norte', 'Noreste', 'Este', 'Sureste', 'Sur', 'Suroeste', 'Oeste', 'Noroeste'];

/** Distancia en km entre dos puntos sobre la Tierra */
export function placeDistanceKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** La localidad de referencia más cercana y su distancia (km) */
export function nearestPlace(lat, lon) {
  let best = REFERENCE_PLACES[0];
  let bestKm = Infinity;
  for (const place of REFERENCE_PLACES) {
    const km = placeDistanceKm(lat, lon, place.lat, place.lon);
    if (km < bestKm) {
      best = place;
      bestKm = km;
    }
  }
  return { place: best, distanceKm: bestKm };
}

/**
 * Lugar del epicentro como lo escribe el SSN: "34 km al Suroeste de León, Nicaragua" o "Cerca de Acapulco, Guerrero".
 * El rumbo va de la localidad hacia el epicentro
 */
export function describePlace(lat, lon) {
  const { place, distanceKm } = nearestPlace(lat, lon);
  const km = Math.round(distanceKm);
  if (km <= NEAR_KM) return `Cerca de ${place.name}, ${place.state}`;
  const dLat = lat - place.lat;
  const dLon = (lon - place.lon) * Math.cos((place.lat * Math.PI) / 180);
  const angle = ((Math.atan2(dLon, dLat) * 180) / Math.PI + 360) % 360; // 0 = Norte, 90 = Este
  const direction = DIRECTIONS[Math.round(angle / 45) % 8];
  return `${km} km al ${direction} de ${place.name}, ${place.state}`;
}
