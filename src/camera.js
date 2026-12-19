import * as Cesium from 'cesium';

/**
 * Set the camera to the home view (San Francisco Bay) on load with a cinematic fly-in.
 * @returns {Function} Cancels the pending or active startup flight.
 */
export function flyToHome(viewer) {
  // Start from a high altitude, then fly down
  viewer.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(-122.4193, 37.7793, 25000),
    orientation: {
      heading: Cesium.Math.toRadians(0),
      pitch: Cesium.Math.toRadians(-90),
      roll: 0.0,
    },
  });

  // Cinematic fly-in after a brief pause
  const timer = setTimeout(() => {
    if (viewer.isDestroyed()) return;
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(-122.4193, 37.7793, 600),
      orientation: {
        heading: Cesium.Math.toRadians(15),
        pitch: Cesium.Math.toRadians(-30),
        roll: 0.0,
      },
      duration: 4.0,
      easingFunction: Cesium.EasingFunction.CUBIC_IN_OUT,
    });
  }, 500);
  return () => {
    clearTimeout(timer);
    if (!viewer.isDestroyed()) viewer.camera.cancelFlight();
  };
}

/** Where the sea edition opens: the North Atlantic, both shores in frame. */
export const SEA_HOME = Object.freeze({
  lon: -38,
  lat: 30,
  startHeightM: 26_000_000,
  heightM: 15_500_000,
});

/**
 * Set the camera to the sea edition's home view: the whole North Atlantic
 * from orbit, eased in from further out.
 * @returns {Function} Cancels the pending or active startup flight.
 */
export function flyToSeaHome(viewer) {
  const orientation = {
    heading: 0,
    pitch: Cesium.Math.toRadians(-90),
    roll: 0.0,
  };
  viewer.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(
      SEA_HOME.lon,
      SEA_HOME.lat,
      SEA_HOME.startHeightM,
    ),
    orientation,
  });
  const timer = setTimeout(() => {
    if (viewer.isDestroyed()) return;
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(
        SEA_HOME.lon,
        SEA_HOME.lat,
        SEA_HOME.heightM,
      ),
      orientation,
      duration: 3.5,
      easingFunction: Cesium.EasingFunction.CUBIC_IN_OUT,
    });
  }, 500);
  return () => {
    clearTimeout(timer);
    if (!viewer.isDestroyed()) viewer.camera.cancelFlight();
  };
}
