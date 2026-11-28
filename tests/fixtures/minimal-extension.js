/* A tiny stand-in for the extension's main file, holding only the four lines
   the wheel tweak attaches to, at the same indentation as in the extension.
   Used by the tests; never loaded by GNOME. */
let monitorSignals = {};

class Extension {
    addAllSlider(mainMenuButton) {
        mainMenuButton.addMenuItem(allslider);
    }

    addDisplayToPanel(display) {
        display.slider = displaySlider;
    }
}
