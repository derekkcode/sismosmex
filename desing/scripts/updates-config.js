/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * ============================================================================
 * CONFIGURACIÓN DE ACTUALIZACIONES (ESTILO SIMPLE JQUAKE / KYOSHIN)
 * ============================================================================
 * Página con la versión oficial del monitor v1.1
 */

export const UPDATES_CONFIG = {
  title: "ⓘ Información",
  pages: [
    {
      page: 1,
      title: "ⓘ Información",
      versions: [
        {
          version: "v1.1",
          changes: [
            "Nueva vigilancia de tsunamis con los boletines oficiales del Centro de Alerta de Tsunamis de la Marina (México) y del PTWC (Pacífico y Caribe): costas coloreadas según la altura de las olas y hora de llegada a cada estado.",
            "Nuevo motor de detección: compara las estaciones que registraron el sismo con las que debieron registrarlo, para evitar falsas detecciones.",
            "La llegada de la onda P se mide con mayor precisión, para un epicentro más exacto.",
            "Los sismos lejanos de otros países ya no se confunden con sismos locales.",
            "Nueva animación mientras se estima el epicentro: círculos amarillos que parpadean antes de confirmarse el sismo.",
            "Nuevo pulso en la estación que detecta movimiento, con el color de su intensidad. Sale una vez y solo se repite si la intensidad aumenta.",
            "Las ondas sísmicas y la X del epicentro se muestran por encima de las estaciones, y la X parpadea durante el sismo.",
            "Nuevo diseño del panel lateral: sismo en curso, sacudida detectada, último sismo e historial.",
            "Durante un sismo confirmado, el mapa se colorea con hexágonos según la intensidad esperada y la que registran las estaciones, solo donde se siente; se quitó el contorno de los estados en alerta.",
            "Al terminar la alerta sísmica, el sismo en curso ya no desaparece del mapa.",
            "El sonido meow suena al confirmarse un sismo moderado o mayor; se quitó el sonido de sismo extremo.",
            "Nueva fuente Ubuntu y ajustes para cambiar el tamaño de la interfaz y del texto.",
            "Se eliminó el recuadro de coincidencia de estaciones."
          ],
          translations: {
            en: [
              "New tsunami monitoring with the official bulletins of the Mexican Navy's Tsunami Warning Center (Mexico) and the PTWC (Pacific and Caribbean): coasts colored by wave height and arrival time for each state.",
              "New detection engine: compares the stations that recorded the earthquake with those that should have, to avoid false detections.",
              "The P-wave arrival is measured more precisely, for a more accurate epicenter.",
              "Distant earthquakes from other countries are no longer mistaken for local ones.",
              "New animation while the epicenter is being estimated: yellow circles that flash before the earthquake is confirmed.",
              "New pulse at the station that detects motion, in the color of its intensity. It appears once and repeats only if the intensity rises.",
              "Seismic waves and the epicenter X are shown above the stations, and the X blinks during the earthquake.",
              "New side panel design: ongoing earthquake, detected shaking, latest earthquake and history.",
              "During a confirmed earthquake, the map is colored with hexagons according to the expected intensity and what the stations record, only where it is felt; removed the outline of states on alert.",
              "When the earthquake alert ends, the ongoing earthquake no longer disappears from the map.",
              "The meow sound plays when a moderate or larger earthquake is confirmed; removed the extreme earthquake sound.",
              "New Ubuntu font and settings to change the interface and text size.",
              "Removed the station coincidence box."
            ],
            ja: [
              "メキシコ海軍の津波警報センター（CAT）と太平洋津波警報センター（PTWC）の公式情報による津波の監視を追加：波の高さに応じた海岸の色分けと、各州への到達予想時刻。",
              "新しい検出エンジン：地震を記録した観測点と、記録するはずだった観測点を比較し、誤検出を防ぎます。",
              "P波の到達時刻をより正確に測定し、震央の精度を向上。",
              "遠方の海外の地震を国内の地震と誤認しなくなりました。",
              "震央の推定中に表示される新しいアニメーション：地震の確定前に黄色い円が点滅します。",
              "揺れを検知した観測点に、震度の色の新しいパルスを表示。一度だけ表示され、震度が上がった場合のみ繰り返します。",
              "地震波と震央の×印を観測点より前面に表示し、地震の発生中は×印が点滅します。",
              "サイドパネルのデザインを一新：発生中の地震、揺れの検出、最新の地震、地震履歴。",
              "確定した地震の発生中は、予想震度と観測点の記録に基づき、揺れを感じる地域だけを震度ごとに六角形で色分けします。警報中の州の輪郭線は削除しました。",
              "地震警報の終了時に、発生中の地震が地図から消えなくなりました。",
              "中規模以上の地震が確定すると meow の音を再生します。極端な地震の音は削除しました。",
              "Ubuntu フォントを採用し、画面表示と文字のサイズを設定で変更できるようになりました。",
              "観測点の一致を示す枠を削除しました。"
            ]
          }
        },
        {
          version: "v1.0",
          changes: [
            "Detección: un sismo solo se declara con al menos 6 sitios independientes y RMS de residuos de 1 s.",
            "Corrección del RMS de epicentro por grados de libertad (n-4), para evitar falsos epicentros con pocos sitios.",
            "Al adjuntar disparos a un evento preliminar se verifica el tiempo de llegada P (tolerancia de 3 s).",
            "Historial de sismos en MongoDB con respaldo del SSN; el historial ya no se borra por ausencia de datos.",
            "Los sismos de USGS anteriores a la última limpieza del historial se ignoran.",
            "Zoom automático que sigue solo ondas sísmicas; Costa Rica requiere detección confirmada por el servidor.",
            "El narrador solo habla durante un sismo activo; se eliminó la alerta por aceleración sin sismo declarado.",
            "El narrador ya no se solapa; mejoras de interfaz, ajustes y catálogo de estaciones.",
            "Corrección del build de despliegue del servidor."
          ],
          translations: {
            en: [
              "Detection: an earthquake is declared only with at least 6 independent stations and a residual RMS of 1 s.",
              "Epicenter RMS corrected for degrees of freedom (n-4), to avoid false epicenters with few stations.",
              "When attaching triggers to a preliminary event, the P arrival time is verified (3 s tolerance).",
              "Earthquake history in MongoDB with SSN backup; history is no longer erased when data is missing.",
              "USGS earthquakes older than the last history cleanup are ignored.",
              "Automatic zoom follows only seismic waves; Costa Rica requires server-confirmed detection.",
              "The narrator speaks only during an active earthquake; removed the acceleration alert without a declared earthquake.",
              "The narrator no longer overlaps; interface, settings and station catalog improvements.",
              "Fixed the server deployment build."
            ],
            ja: [
              "検出：少なくとも6つの独立した観測点があり、残差RMSが1秒の場合にのみ地震を発表します。",
              "観測点が少ない場合の誤った震央を防ぐため、震央RMSを自由度（n-4）で補正。",
              "予備の震源に検出をつなぐ際、P波の到達時刻を検証します（許容差3秒）。",
              "MongoDBの地震履歴とSSNのバックアップ。データがない場合に履歴が消去されなくなりました。",
              "履歴の最後の整理より前のUSGS地震は無視されます。",
              "自動ズームは地震波のみに追従します。コスタリカはサーバーで確認された検出が必要です。",
              "ナレーションは地震の発生中のみ再生されます。宣言されていない加速度による警報を削除しました。",
              "ナレーションの重なりを修正。インターフェース、設定、観測点カタログを改善。",
              "サーバーのデプロイビルドを修正しました。"
            ]
          }
        },
        {
          version: "v8.6.0",
          changes: [
            "Nuevo motor sismológico de alta precisión en tiempo real con inversión hipocentral optimizada.",
            "Modelo de tiempos de viaje 1D esférico (IASP91 / AK135) con curvatura terrestre y refracción en Moho (fases Pg y Pn).",
            "Asociación predictiva de onda S con relación de Wadati (Vp/Vs = 1.732) y confirmación física instantánea.",
            "Visualización de ShakeMap dinámico con isoseistas concéntricas de intensidad Mercalli en tiempo real sobre el mapa.",
            "Estimador proxy Mwp para evitar la saturación de magnitud en terremotos de gran energía.",
            "Muestreo espacial continuo mediante distribución Sunflower Spiral de Vogel (Golden Angle) para eliminación de sesgos de grilla.",
            "Función de pérdida Pseudo-Huber robusta para inmunidad ante retrasos de red, fluctuaciones de telemetría y anomalías de datos.",
            "Escalado dinámico de clusters sísmicos (Niveles 1, 2 y 3) con emisión secuencial de reportes de refinamiento continuo.",
            "Estimación matemática del tiempo de origen t0 mediante mediana estadística robusta.",
            "Nueva interfaz adaptativa para teléfonos móviles con pantalla dividida (mapa interactivo y dock inferior).",
            "Navegación móvil simplificada con acceso directo a Información y Tiempo Real.",
            "Visualización dual en móvil con panel de intensidades e historial sísmico simultáneo.",
            "Enfoque y encuadre automático de cámara al seleccionar cualquier sismo del historial en teléfonos móviles.",
            "Ampliación del nivel de zoom y centrado de precisión para eventos sísmicos internacionales en América.",
            "Optimización de sensibilidad y filtrado anti-ruido para la red sísmica institucional."
          ],
          translations: {
            en: [
              "New high-precision real-time seismological engine with optimized hypocentral inversion.",
              "Spherical 1D travel-time model (IASP91 / AK135) with Earth curvature and Moho refraction (Pg and Pn phases).",
              "Predictive S-wave association using the Wadati relation (Vp/Vs = 1.732) and instant physical confirmation.",
              "Dynamic ShakeMap with concentric Mercalli intensity isoseismals displayed in real time on the map.",
              "Mwp proxy estimator to avoid magnitude saturation in large earthquakes.",
              "Continuous spatial sampling using Vogel's Sunflower Spiral distribution (Golden Angle) to remove grid bias.",
              "Robust Pseudo-Huber loss function, immune to network delays, telemetry fluctuations and data anomalies.",
              "Dynamic scaling of seismic clusters (Levels 1, 2 and 3) with sequential emission of continuous refinement reports.",
              "Robust statistical estimation of the origin time t0 using the median.",
              "New adaptive interface for mobile phones with split screen (interactive map and bottom dock).",
              "Simplified mobile navigation with direct access to Information and Real-Time.",
              "Dual mobile view with intensity panel and seismic history shown at the same time.",
              "Automatic camera focus and framing when selecting any earthquake from the history on mobile phones.",
              "Improved zoom level and precise centering for international seismic events in the Americas.",
              "Sensitivity optimization and anti-noise filtering for the institutional seismic network."
            ],
            ja: [
              "震源インバージョンを最適化した、リアルタイムの新しい高精度地震解析エンジン。",
              "地球の曲率とモホ面屈折（Pg・Pn相）を考慮した球対称1次元走時モデル（IASP91 / AK135）。",
              "ワダティ関係（Vp/Vs = 1.732）によるS波の予測的関連付けと、即時の物理的確認。",
              "リアルタイムで地図上にメルカリ震度の等震度線を表示する動的ShakeMap。",
              "大地震での規模の飽和を防ぐためのMwp代理推定器。",
              "Vogelのサンフラワー・スパイラル分布（黄金角）による連続的な空間サンプリングで、グリッドの偏りを除去。",
              "ネットワーク遅延、テレメトリの変動、データ異常に強いロバストなPseudo-Huber損失関数。",
              "地震クラスタのスケーリング（レベル1・2・3）と、継続的な精査レポートの逐次発行。",
              "中央値を用いた、発生時刻t0の統計的にロバストな推定。",
              "分割画面（対話型地図と下部ドック）を備えた、スマートフォン向けの新しい適応型インターフェース。",
              "「情報」とリアルタイム表示へ直接アクセスできる、簡素化されたモバイルナビゲーション。",
              "スマートフォンで、震度パネルと地震履歴を同時に表示するデュアル表示。",
              "スマートフォンで履歴から地震を選択すると、カメラが自動的にフォーカスと位置調整を行います。",
              "アメリカ大陸の国際地震イベントに対する、ズームレベルと中心合わせの精度向上。",
              "機関の地震観測網向けに、感度の最適化とノイズ除去フィルタを改善。"
            ]
          }
        }
      ]
    }
  ]
};
