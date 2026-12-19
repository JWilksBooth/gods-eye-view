/**
 * Named waters for the sea edition: the seas, gulfs, bays, channels, straits
 * and canals people ask about, each with an approximate box and a point of
 * open water in it.
 *
 * Geocoders know most of these names only as a point on a label, or draw
 * their box the whole way round the world when the place lies on both sides
 * of the antimeridian, so a search "in the Gulf of Mexico" would look at
 * nothing, or at everything. A box also holds whatever land and neighbouring
 * water lies in its corners, which is why answers call it approximate. It
 * stops short where reaching every coast would take in a far busier
 * neighbour: Tokyo Bay for the Sea of Japan, Miami for the Gulf of Mexico.
 *
 * Plain data and one lookup: no services, nothing fetched.
 */

/**
 * Name as it reads in a sentence -> [west, south, east, north, lon, lat]. A
 * box whose west edge exceeds its east edge crosses the antimeridian.
 */
const WATERS = Object.freeze({
  // Oceans. A box wide enough for every coast of one would hold another's
  // busiest ports, so these keep to the open ocean where the two conflict.
  'the Arctic Ocean': [-180, 66.5, 180, 90, 0, 82],
  'the Atlantic Ocean': [-82, -60, 20, 65, -40, 25],
  'the North Atlantic': [-82, 0, 0, 65, -40, 35],
  'the South Atlantic': [-70, -60, 20, 0, -15, -30],
  'the Pacific Ocean': [122, -60, -100, 60, -150, 0],
  'the North Pacific': [122, 0, -100, 60, -170, 30],
  'the South Pacific': [145, -60, -70, 0, -130, -30],
  'the Indian Ocean': [20, -60, 100, 25, 75, -20],
  'the Southern Ocean': [-180, -85, 180, -60, 0, -62],

  // Arctic seas and passages
  'the Barents Sea': [17, 67, 69, 81, 37, 74],
  'the White Sea': [32, 63.7, 44.5, 68.7, 38.2, 65.4],
  'the Kara Sea': [55.2, 68.2, 102.4, 81.3, 72, 75.5],
  'the Laptev Sea': [96, 70.6, 139, 81.3, 125, 76],
  'the East Siberian Sea': [138.7, 68.4, 179.6, 77.5, 164, 73.5],
  'the Chukchi Sea': [175.5, 65.6, -156.4, 71.5, -171, 69.5],
  'the Beaufort Sea': [-156.7, 69.1, -122.4, 76.5, -139, 72.5],
  'the Greenland Sea': [-32, 66, 18, 83, -3, 75],
  'the Norwegian Sea': [-14, 61, 20, 76, 2, 67],
  'Baffin Bay': [-82.1, 69.8, -54.2, 78.7, -67, 73.5],
  'the Davis Strait': [-69.4, 60.1, -44.7, 70, -57, 65.5],
  'the Denmark Strait': [-32, 64.5, -21, 69, -27.5, 66.6],
  'the Hudson Strait': [-81, 60.2, -64.6, 64.9, -71.5, 61.9],
  'Hudson Bay': [-95.1, 54.6, -76.4, 66.1, -86, 59.5],
  'the Northwest Passage': [-128, 67, -75, 77, -89, 74.1],
  'the Northern Sea Route': [57, 67, -168, 81, 125, 76],

  // Northern Europe
  'the GIUK gap': [-43, 58, -3, 69, -13, 62.5],
  'the North Sea': [-4.2, 50.9, 9.8, 60.9, 3, 56],
  'Dogger Bank': [0.5, 53.9, 5, 55.9, 2.5, 54.9],
  'the German Bight': [6, 53.3, 9.2, 55.3, 7.4, 54.1],
  'the Wadden Sea': [4.7, 52.8, 9, 55.6, 5.2, 53.2],
  'the Skagerrak': [7, 56.8, 11.5, 59.8, 9.6, 58.1],
  'the Kattegat': [10.2, 55.6, 13, 58.4, 11.4, 56.9],
  'the Danish straits': [9.4, 54.3, 13.1, 56.3, 11, 55.35],
  'the Great Belt': [10.6, 54.6, 11.5, 55.9, 11, 55.35],
  'the Øresund': [12.2, 55.2, 13.1, 56.3, 12.65, 55.5],
  'the Baltic Sea': [9.8, 53.6, 30.3, 65.9, 19.5, 57.5],
  'the Gulf of Bothnia': [17, 59.6, 25.5, 66, 19.8, 62],
  'the Gulf of Finland': [22.8, 59, 30.3, 60.8, 26.5, 59.9],
  'the Gulf of Gdańsk': [18.4, 54.3, 19.9, 54.9, 19.2, 54.6],
  'the Kiel Canal': [9.1, 53.85, 10.2, 54.4, 9.68, 54.31],
  'the English Channel': [-6, 48.4, 1.8, 51.2, -2.5, 49.9],
  'the Dover Strait': [1, 50.7, 2.1, 51.4, 1.5, 51],
  'the Solent': [-1.6, 50.65, -1, 50.92, -1.25, 50.77],
  'the Thames Estuary': [0.4, 51.3, 1.6, 51.8, 1, 51.55],
  'the Bristol Channel': [-6.4, 50.9, -2.4, 51.8, -4.3, 51.35],
  'the Celtic Sea': [-11, 48, -5, 52, -8, 50.3],
  'the Irish Sea': [-6.7, 51.6, -2.7, 55, -5, 53.8],
  "St George's Channel": [-7, 51.5, -4.3, 53, -5.8, 52.1],
  'the North Channel': [-6.5, 54.5, -4.8, 55.6, -5.45, 54.9],
  'Scapa Flow': [-3.3, 58.8, -2.85, 59, -3.05, 58.9],
  'the Bay of Biscay': [-10, 43.2, -0.9, 48.5, -5, 45.5],

  // Mediterranean and Black Sea
  'the Mediterranean Sea': [-5.7, 30.2, 36.3, 45.8, 18.5, 35],
  'the western Mediterranean': [-5.7, 35, 16.3, 44.5, 6, 39.5],
  'the central Mediterranean': [9, 30.2, 20.5, 39, 15, 34.5],
  'the eastern Mediterranean': [20, 30.8, 36.3, 41, 28, 33.8],
  'the Strait of Gibraltar': [-6.1, 35.7, -5.2, 36.25, -5.55, 35.95],
  'the Gulf of Cádiz': [-9, 35.8, -5.9, 37.4, -7.5, 36.4],
  'the Alboran Sea': [-5.7, 35, -1.2, 36.9, -3.2, 36],
  'the Balearic Sea': [-0.4, 38.6, 4.3, 42, 2, 40.3],
  'the Gulf of Lion': [3, 41.9, 6, 43.6, 4.3, 42.7],
  'the Ligurian Sea': [7.4, 42.9, 10.4, 44.5, 8.9, 43.7],
  'the Tyrrhenian Sea': [8.9, 37.7, 16.3, 44.1, 12, 39.9],
  'the Strait of Sicily': [10.2, 35.8, 14, 38, 11.8, 37.2],
  'the Strait of Messina': [15.4, 37.8, 15.85, 38.35, 15.58, 38.05],
  'the Adriatic Sea': [12.2, 39.7, 20, 45.8, 16.8, 42.5],
  'the Ionian Sea': [15, 36.4, 23.2, 40.5, 18.5, 37.5],
  'the Aegean Sea': [22.5, 35.2, 28.4, 41.1, 25.1, 38.9],
  'the Saronic Gulf': [22.9, 37.2, 24.1, 38.1, 23.6, 37.7],
  'the Corinth Canal': [22.85, 37.85, 23.1, 38, 22.98, 37.93],
  'the Levantine Sea': [27.5, 30.8, 36.3, 37, 31.5, 33.8],
  'the Gulf of Sidra': [15, 30.2, 20.2, 32.6, 18, 31.6],
  'the Turkish Straits': [26, 39.9, 29.3, 41.3, 28, 40.75],
  'the Dardanelles': [26.1, 39.9, 27, 40.5, 26.62, 40.32],
  'the Sea of Marmara': [26.6, 40.3, 30, 41.1, 28, 40.75],
  'the Bosporus': [28.9, 40.95, 29.25, 41.3, 29.05, 41.06],
  'the Black Sea': [27.4, 40.9, 41.8, 47.2, 34, 43.3],
  'the Kerch Strait': [36.2, 45, 36.9, 45.55, 36.5, 45.2],
  'the Sea of Azov': [34.8, 45.2, 39.4, 47.3, 36.7, 46.1],
  'the Caspian Sea': [46.6, 36.5, 54.1, 47.2, 50.8, 41.5],

  // Red Sea, Persian Gulf and Indian Ocean
  'the Suez Canal': [32.2, 29.85, 32.65, 31.35, 32.38, 30.33],
  'the Gulf of Suez': [32.3, 27.2, 34.3, 30, 32.95, 28.8],
  'the Gulf of Aqaba': [34.3, 27.9, 35.05, 29.6, 34.7, 28.8],
  'the Red Sea': [32.3, 12.4, 43.6, 30, 38.6, 20],
  'the Bab el-Mandeb': [42.9, 12.3, 43.7, 13.3, 43.35, 12.6],
  'the Gulf of Aden': [42.5, 10.4, 51.3, 15.3, 48, 12.5],
  'the waters off the Horn of Africa': [41, -2, 55, 16, 52, 8],
  'the Arabian Sea': [51, -0.7, 74.5, 25.6, 64, 15],
  'the Gulf of Oman': [56.2, 22.4, 61.5, 26.4, 59.3, 24.6],
  'the Strait of Hormuz': [55.6, 25.5, 57.2, 27.2, 56.5, 26.5],
  'the Persian Gulf': [47.6, 23.9, 57.2, 30.6, 51.2, 27.2],
  'the Palk Strait': [78.8, 8.9, 80.5, 10.4, 79.6, 9.7],
  'the Bay of Bengal': [79.6, 5.5, 95.3, 23.6, 88, 14],
  'the Andaman Sea': [92.1, 5.5, 99, 17.5, 95.5, 10.6],
  'the Mozambique Channel': [32.5, -26.6, 49.3, -10.6, 41.2, -18],

  // Southeast and east Asia
  'the Strait of Malacca': [95.4, 0.7, 103.6, 8.4, 99.7, 4.2],
  'the Singapore Strait': [103.3, 1, 104.6, 1.65, 103.75, 1.15],
  'the Gulf of Thailand': [99.1, 6.1, 105.2, 13.6, 101.5, 10],
  'the South China Sea': [102.3, -3.3, 122.3, 23.8, 114, 13.5],
  'the Gulf of Tonkin': [105.5, 17.8, 110.2, 22, 107.5, 19.6],
  'the Spratly Islands': [111, 6, 117.9, 12.1, 112.2, 9.6],
  'the Paracel Islands': [111, 15.6, 113, 17.2, 112.1, 16.3],
  'Scarborough Shoal': [117.4, 14.9, 118.1, 15.4, 117.8, 15.05],
  'the Java Sea': [104.6, -7.8, 119.5, -2.5, 110, -5],
  'the Sunda Strait': [104.5, -7, 106.1, -5.6, 105.1, -6.4],
  'the Lombok Strait': [115.4, -9, 116.2, -8.1, 115.75, -8.7],
  'the Makassar Strait': [116.1, -5.4, 120.9, 1.3, 118, -2],
  'the Flores Sea': [117, -8.9, 123, -5.5, 119.8, -7.4],
  'the Banda Sea': [120.2, -8.8, 133.2, -0.8, 127, -5.8],
  'the Molucca Sea': [123.3, -1.9, 128.6, 4.3, 126, 0.2],
  'the Timor Sea': [122.8, -13.9, 132.8, -8.1, 127.5, -11.3],
  'the Arafura Sea': [130.7, -12.5, 142.2, -3, 135.5, -9],
  'the Celebes Sea': [117, 0.8, 125.7, 7.9, 122, 3.6],
  'the Sulu Sea': [116.7, 5, 123.5, 12.9, 120, 8.2],
  'Manila Bay': [120.5, 14.2, 121, 14.85, 120.75, 14.5],
  'the Philippine Sea': [122, 2.6, 146.4, 34.2, 132, 17],
  'the Luzon Strait': [119.9, 18.4, 122.6, 22.2, 121.1, 20],
  'the Taiwan Strait': [117.3, 22.5, 121.3, 25.6, 119.3, 24.1],
  'the Pearl River Estuary': [113.3, 21.7, 114.3, 23, 113.75, 22.2],
  'the East China Sea': [119, 23.6, 131, 33.3, 125, 29],
  'Hangzhou Bay': [120.1, 29.8, 122.1, 31, 121.7, 30.45],
  'the Yangtze Estuary': [120.8, 30.8, 122.6, 32.1, 122.3, 31.1],
  'the Yellow Sea': [119, 31.9, 127, 40.1, 123.2, 35],
  'the Bohai Sea': [117.4, 37, 122.4, 41, 119.9, 38.6],
  'the Korea Strait': [126.3, 32.4, 131, 36.1, 128.4, 33.8],
  'the Sea of Japan': [127.3, 35.75, 142.3, 52, 134, 39.7],
  'the Seto Inland Sea': [130.8, 32.8, 135.5, 34.9, 134.5, 34.4],
  'Tokyo Bay': [139.55, 34.9, 140.15, 35.75, 139.85, 35.45],
  'the Tsugaru Strait': [139.9, 40.8, 141.6, 41.9, 140.5, 41.4],
  'the La Pérouse Strait': [141, 45.2, 143, 46.7, 142, 45.75],
  'the Sea of Okhotsk': [135.1, 43.2, 157.3, 59.9, 149.5, 52.5],

  // Australia, New Zealand and the southwest Pacific
  'the Coral Sea': [142.7, -30, 170, -8.9, 155, -17],
  'the Great Barrier Reef': [142.7, -24.2, 153.5, -9.8, 147.2, -18.3],
  'the Torres Strait': [141, -11.2, 143.4, -9, 141.8, -10.1],
  'the Gulf of Carpentaria': [135.3, -17.8, 142, -12.1, 139, -14.2],
  'the Bismarck Sea': [141.9, -6, 152.8, -1.3, 147.3, -3.9],
  'the Solomon Sea': [146.9, -11.8, 162.2, -4.2, 154.3, -8.3],
  'the Tasman Sea': [146.3, -50.8, 175.3, -29.8, 160, -38],
  'Bass Strait': [143.5, -41.2, 149.5, -37.7, 146, -39.8],
  'Port Phillip Bay': [144.3, -38.4, 145.15, -37.8, 144.85, -38.1],
  'the Great Australian Bight': [123.5, -37, 136, -31.4, 130, -34],
  'Cook Strait': [174, -41.8, 175.3, -40.7, 174.5, -41.3],
  'New Zealand': [166, -47.5, 179, -34, 172.2, -40.2],
  Fiji: [176.8, -20.8, -178, -15.7, 179.3, -17.9],

  // North Pacific and western North America
  'the Bering Sea': [162.7, 50.9, -157, 66.1, -175, 58],
  'the Bering Strait': [-171, 64.9, -166.5, 66.5, -168.5, 65.75],
  'the Aleutian Islands': [172, 51, -163, 55.3, -171.9, 52.4],
  'the Gulf of Alaska': [-163.5, 54, -136.5, 60.7, -146, 57.5],
  'Cook Inlet': [-154.3, 58.8, -149, 61.6, -152.4, 59.9],
  'Prince William Sound': [-148.8, 59.8, -145.6, 61.3, -147, 60.6],
  'the Inside Passage': [-136.5, 47.9, -122.2, 59.5, -128.2, 51.7],
  'the Strait of Georgia': [-125.3, 48.8, -122.7, 50.2, -123.8, 49.3],
  'the Salish Sea': [-125.3, 47, -122.1, 50.4, -123.1, 48.3],
  'the Strait of Juan de Fuca': [-124.9, 47.9, -122.6, 48.7, -123.8, 48.25],
  'Puget Sound': [-123.2, 47, -122.1, 48.5, -122.45, 47.7],
  'the US West Coast': [-126, 32.4, -117, 48.5, -125, 41],
  'San Francisco Bay': [-122.6, 37.4, -121.5, 38.2, -122.32, 37.7],
  'the Golden Gate': [-122.65, 37.75, -122.4, 37.88, -122.5, 37.81],
  'Monterey Bay': [-122.2, 36.5, -121.7, 37, -122, 36.8],
  'the Santa Barbara Channel': [-120.6, 33.9, -119, 34.5, -119.8, 34.22],
  'San Pedro Bay': [-118.3, 33.6, -118, 33.8, -118.17, 33.7],
  'the Gulf of California': [-115, 22.8, -106.8, 32, -111.2, 27],
  'the Gulf of Panama': [-80.5, 7.4, -77.7, 9.1, -79.4, 8],
  'the Panama Canal': [-80.1, 8.8, -79.4, 9.45, -79.92, 9.2],

  // Gulf of Mexico, Caribbean and eastern North America
  'the Gulf of Mexico': [-98, 18, -81.7, 31, -90, 25],
  'the US Gulf Coast': [-98, 25.8, -81.7, 31, -90, 28.6],
  'the Bay of Campeche': [-97.3, 18, -90.3, 21.1, -94.2, 20],
  'Galveston Bay': [-95.2, 29.2, -94.4, 29.85, -94.87, 29.5],
  'the Houston Ship Channel': [-95.35, 29.25, -94.65, 29.8, -94.87, 29.5],
  'Tampa Bay': [-82.85, 27.45, -82.35, 28.05, -82.58, 27.65],
  'the Straits of Florida': [-83.1, 22.9, -78.1, 26.7, -80.5, 24.1],
  'the Yucatán Channel': [-87.4, 21.2, -84.7, 22.7, -85.8, 21.8],
  'the Windward Passage': [-75, 18.9, -73, 20.6, -74, 19.9],
  'the Mona Passage': [-69, 17.5, -67, 19, -67.6, 18.4],
  'the Caribbean Sea': [-88.4, 9.2, -59.2, 22.7, -75, 15],
  'the Gulf of Venezuela': [-72.2, 10.9, -69.9, 12.5, -71.1, 11.6],
  'the Gulf of Paria': [-62.9, 9.9, -61.4, 10.85, -62, 10.4],
  'the Bermuda Triangle': [-80.3, 18.3, -64.7, 32.5, -72, 26],
  'the Sargasso Sea': [-70.1, 20, -50, 35.1, -60, 28],
  'the US East Coast': [-82, 24.5, -66.8, 45, -74, 37],
  'Chesapeake Bay': [-77.4, 36.8, -75.6, 39.7, -76.15, 38],
  'Hampton Roads': [-76.6, 36.75, -76, 37.15, -76.36, 36.97],
  'Delaware Bay': [-75.7, 38.7, -74.8, 40, -75.15, 39.05],
  'the New York Bight': [-74.3, 38.9, -71.8, 41, -73.2, 40],
  'New York Harbor': [-74.3, 40.4, -73.8, 40.9, -74.05, 40.65],
  'Long Island Sound': [-73.9, 40.7, -72.1, 41.4, -72.9, 41.08],
  'the Cape Cod Canal': [-70.7, 41.7, -70.45, 41.82, -70.57, 41.76],
  'the Gulf of Maine': [-71, 41.6, -65.7, 44.8, -68.2, 42.8],
  'Georges Bank': [-69.5, 40, -65.7, 42.3, -67.5, 41.2],
  'the Bay of Fundy': [-67.3, 44.1, -63.3, 46, -66.4, 44.8],
  'the Gulf of St. Lawrence': [-66.8, 45.5, -54.7, 51.6, -62, 48.4],
  'the St. Lawrence River': [-76.6, 44, -64.4, 50.4, -69, 48.4],
  'the Grand Banks': [-55, 42.8, -48, 47.5, -51, 45],
  'the Labrador Sea': [-65, 47.5, -43.9, 60.4, -52, 56],

  // Great Lakes
  'the Great Lakes': [-92.3, 41.3, -76, 49.1, -82.3, 44.8],
  'Lake Superior': [-92.3, 46.4, -84.3, 49.1, -87, 47.7],
  'Lake Michigan': [-88.1, 41.6, -84.7, 46.1, -87, 43.3],
  'Lake Huron': [-84.8, 43, -79.7, 46.4, -82.3, 44.8],
  'Lake Erie': [-83.6, 41.3, -78.8, 43, -81, 42.2],
  'Lake Ontario': [-79.9, 43.1, -76, 44.4, -77.8, 43.6],

  // South America and Africa
  'the Río de la Plata': [-58.7, -36.4, -54.8, -33.7, -56.5, -35.3],
  'the Argentine Sea': [-69.5, -55.5, -55, -37.5, -62, -46],
  'the Strait of Magellan': [-74.8, -54.2, -68.2, -52.1, -70.7, -53.4],
  'the waters off Cape Horn': [-69, -57, -65.5, -55, -67.3, -56.2],
  'the Drake Passage': [-70, -63, -54, -55.3, -64, -59],
  'the Gulf of Guinea': [-8, -2, 10.2, 6.7, 3, 2],
  'the Bight of Benin': [0.9, 4.6, 5.8, 6.7, 3.2, 5.3],
  'the Bight of Bonny': [6.5, 2.9, 10, 5, 7.8, 3.8],
  'the waters off the Cape of Good Hope': [17, -35.6, 20.2, -33.4, 18, -34.8],

  // Antarctic waters
  'the Scotia Sea': [-58, -62, -25.5, -52.5, -44, -57],
  'the Weddell Sea': [-62, -78.5, -10.9, -62, -40, -72],
  'the Ross Sea': [160, -78.7, -150, -70, -175, -74.5],
  'the Amundsen Sea': [-127, -75.5, -98.5, -70, -108, -73],
  'the Bellingshausen Sea': [-100, -74, -69.5, -66, -83, -70.5],
  'the waters off the Antarctic Peninsula': [
    -75, -70, -53, -60.5, -59.2, -62.6,
  ],
});

/**
 * Other names for the same waters. Case, accents, a leading "the" and word
 * order ("Malacca Strait", "Straits of Malacca") need no entry.
 */
const OTHER_NAMES = Object.freeze({
  'the Arctic Ocean': ['Arctic', 'Arctic Sea'],
  'the Atlantic Ocean': ['Atlantic'],
  'the North Atlantic': ['North Atlantic Ocean'],
  'the South Atlantic': ['South Atlantic Ocean'],
  'the Pacific Ocean': ['Pacific'],
  'the North Pacific': ['North Pacific Ocean'],
  'the South Pacific': ['South Pacific Ocean'],
  'the Southern Ocean': ['Antarctic Ocean', 'Antarctic', 'Antarctica'],
  'the Northwest Passage': ['North West Passage'],
  'the Northern Sea Route': ['Northeast Passage', 'North East Passage'],
  'the GIUK gap': ['Greenland-Iceland-UK gap'],
  'the German Bight': ['Deutsche Bucht', 'Heligoland Bight'],
  'the Wadden Sea': ['Waddenzee'],
  'the Great Belt': ['Great Belt Strait', 'Storebælt'],
  'the Øresund': ['Øresund Strait'],
  'the Baltic Sea': ['Baltic'],
  'the Gulf of Gdańsk': ['Gdańsk Bay'],
  'the Kiel Canal': ['Nord-Ostsee-Kanal'],
  'the English Channel': ['the Channel', 'La Manche'],
  'the Dover Strait': ['Pas de Calais'],
  'the Mediterranean Sea': ['Mediterranean'],
  'the western Mediterranean': [
    'western Mediterranean Sea',
    'West Mediterranean',
  ],
  'the central Mediterranean': ['central Mediterranean Sea'],
  'the eastern Mediterranean': [
    'eastern Mediterranean Sea',
    'East Mediterranean',
  ],
  'the Gulf of Lion': ['Golfe du Lion', 'Gulf of Lions'],
  'the Strait of Sicily': ['Sicilian Channel', 'Sicily Channel'],
  'the Adriatic Sea': ['Adriatic'],
  'the Aegean Sea': ['Aegean'],
  'the Levantine Sea': ['Levant Sea'],
  'the Gulf of Sidra': ['Gulf of Sirte'],
  'the Dardanelles': ['Dardanelles Strait', 'Çanakkale Strait'],
  'the Bosporus': [
    'Bosphorus',
    'Bosporus Strait',
    'Bosphorus Strait',
    'Istanbul Strait',
  ],
  'the Gulf of Aqaba': ['Gulf of Eilat'],
  'the Bab el-Mandeb': [
    'Bab el-Mandeb Strait',
    'Bab el-Mandab',
    'Bab el-Mandab Strait',
    'Bab al-Mandab',
    'Bab al-Mandab Strait',
    'Mandeb Strait',
  ],
  'the waters off the Horn of Africa': ['Horn of Africa', 'Somali Basin'],
  'the Gulf of Oman': ['Sea of Oman'],
  'the Strait of Hormuz': ['Hormuz'],
  'the Persian Gulf': ['Arabian Gulf'],
  'the Palk Strait': ['Palk Bay'],
  'the Strait of Malacca': [
    'Strait of Melaka',
    'Straits of Malacca and Singapore',
  ],
  'the Gulf of Thailand': ['Gulf of Siam'],
  'the South China Sea': ['West Philippine Sea'],
  'the Gulf of Tonkin': ['Beibu Gulf'],
  'the Spratly Islands': ['Spratlys'],
  'the Paracel Islands': ['Paracels'],
  'the Makassar Strait': ['Macassar Strait'],
  'the Molucca Sea': ['Maluku Sea'],
  'the Celebes Sea': ['Sulawesi Sea'],
  'the Luzon Strait': ['Bashi Channel'],
  'the Taiwan Strait': ['Formosa Strait'],
  'the Pearl River Estuary': ['Pearl River Delta', 'Pearl River Mouth'],
  'the Yangtze Estuary': ['Yangtze River Estuary', 'Yangtze River Mouth'],
  'the Bohai Sea': ['Bohai', 'Bo Hai', 'Bohai Gulf', 'Bohai Bay'],
  'the Korea Strait': ['Tsushima Strait'],
  'the Sea of Japan': ['East Sea', 'Sea of Japan (East Sea)'],
  'the Seto Inland Sea': ['Inland Sea of Japan'],
  'the La Pérouse Strait': ['Soya Strait'],
  'Port Phillip Bay': ['Port Phillip'],
  Fiji: ['Fiji Islands'],
  'the Aleutian Islands': ['Aleutians'],
  'the Strait of Juan de Fuca': ['Juan de Fuca'],
  'the US West Coast': ['West Coast of the United States'],
  'the Golden Gate': ['Golden Gate Strait'],
  'the Gulf of California': ['Sea of Cortez', 'Sea of Cortés'],
  'the Gulf of Mexico': ['Gulf of America'],
  'the US Gulf Coast': ['Gulf Coast', 'Gulf Coast of the United States'],
  'the Bay of Campeche': ['Bahía de Campeche'],
  'the Caribbean Sea': ['Caribbean'],
  'the US East Coast': ['East Coast of the United States'],
  'New York Harbor': ['New York Bay'],
  'the St. Lawrence River': ['St. Lawrence Seaway', 'St. Lawrence Estuary'],
  'the Grand Banks': ['Grand Bank', 'Grand Banks of Newfoundland'],
  'the Río de la Plata': ['River Plate', 'La Plata River'],
  'the waters off Cape Horn': ['Cape Horn'],
  'the Bight of Bonny': ['Bight of Biafra'],
  'the waters off the Cape of Good Hope': ['Cape of Good Hope'],
  'the waters off the Antarctic Peninsula': ['Antarctic Peninsula'],
});

/**
 * A name as it is looked up: plain lower-case words, with "Gulf of X" and
 * "X Gulf" alike, and without a closing "area", "region" or "waters".
 */
function lookupKey(name) {
  const words = String(name ?? '')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/ø/g, 'o')
    .replace(/æ/g, 'ae')
    .replace(/['’.]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the /, '')
    .replace(/ (?:area|region|waters)$/, '')
    .replace(/\bsaint\b/g, 'st')
    .replace(/\bstraits\b/g, 'strait')
    .replace(/\bharbour\b/g, 'harbor');
  const turned =
    /^(bay|bight|channel|gulf|sea|sound|strait) of (?:the )?(.+)$/.exec(words);
  return turned ? `${turned[2]} ${turned[1]}` : words;
}

/** Every named water, as `findSeaPlace` returns it. */
export const SEA_PLACES = Object.freeze(
  Object.entries(WATERS).map(([name, [west, south, east, north, lon, lat]]) =>
    Object.freeze({
      name,
      otherNames: Object.freeze(OTHER_NAMES[name] ?? []),
      bounds: Object.freeze({ west, south, east, north }),
      point: Object.freeze({ lat, lon }),
    }),
  ),
);

const BY_KEY = new Map(
  SEA_PLACES.flatMap((place) =>
    [place.name, ...place.otherNames].map((name) => [lookupKey(name), place]),
  ),
);

/**
 * The named water a place name means, or null for any other name.
 * @param {string} name
 * @returns {{name: string, otherNames: readonly string[],
 *   bounds: {west: number, south: number, east: number, north: number},
 *   point: {lat: number, lon: number}}|null}
 */
export function findSeaPlace(name) {
  return BY_KEY.get(lookupKey(name)) ?? null;
}
