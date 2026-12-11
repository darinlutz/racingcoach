using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;

namespace RacingCoach.Collector;

// The Manage Overlays tab and the header's Launch Overlays button (OverlayManager): a card per overlay with its Enabled
// switch, Open/Close, Reset position, where it is (typed X and Y, applied with Enter) and its opacity, and its own
// options: the Relative overlay's cars ahead and behind, the Standings overlay's cars of the driver's class and of
// each other class, and the Radar overlay's range. The Rotation overlay's card only shows to Coaches and
// Admins, as the overlay is theirs.
public partial class MainWindow
{
    private const string TargetTelemetryId = "targetTelemetry";
    private const string RotationId = "rotation";
    private const string SteeringId = "steering";
    private const string RelativeId = "relative";
    private const string StandingsId = "standings";
    private const string RadarId = "radar";

    private OverlayManager _overlays = null!;
    private readonly List<OverlayCard> _overlayCards = [];
    // Set while the cards are being filled in, so their own change events don't save what's being shown
    private bool _fillingOverlayCards;

    private bool RotationAllowed => _uploadState == UploadSetupState.Active && _engine.CanCoach;

    private sealed class OverlayCard
    {
        public required OverlayManager.Kind Kind;
        public required Border Root;
        public required TextBlock Name;
        public required TextBlock Description;
        public required TextBlock EnabledLabel;
        public required ToggleButton Enabled;
        public required Button OpenButton;
        public required Button ResetButton;
        public required TextBlock PositionLabel;
        public required TextBox X;
        public required TextBox Y;
        public required TextBlock PositionNote;
        public required TextBlock OpacityLabel;
        public required Slider Opacity;
        public required TextBlock OpacityText;
        public readonly List<CardOption> Options = [];
        public string? PositionNoteKey;
    }

    // One of an overlay's own choices: its label, the choices, and how it's read from and saved to collector.json
    private sealed record CardOption(string LabelKey, int[] Values, Func<CollectorSettings, int> Get, Action<CollectorSettings, int> Set)
    {
        public TextBlock Label { get; } = new() { FontSize = 12, VerticalAlignment = VerticalAlignment.Center };
        public ComboBox? Combo { get; set; }
    }

    private static CardOption[] OptionsFor(string id) => id switch
    {
        RelativeId =>
        [
            new("overlays.carsAhead", [1, 2, 3, 4, 5, 6], s => s.RelativeAhead, (s, n) => s.RelativeAhead = n),
            new("overlays.carsBehind", [1, 2, 3, 4, 5, 6], s => s.RelativeBehind, (s, n) => s.RelativeBehind = n),
        ],
        StandingsId =>
        [
            new("overlays.myClassCars", [3, 5, 8, 10, 12, 15, 20], s => s.StandingsMyClass, (s, n) => s.StandingsMyClass = n),
            new("overlays.otherClassCars", [0, 1, 2, 3, 4, 5, 6], s => s.StandingsOtherClasses, (s, n) => s.StandingsOtherClasses = n),
        ],
        _ => [],
    };

    // An open overlay takes its options at once
    private void ApplyOverlayOptions(CollectorSettings settings)
    {
        if (_overlays.Get(RelativeId) is RelativeWindow relative)
            relative.SetRows(settings.RelativeAhead, settings.RelativeBehind);
        if (_overlays.Get(StandingsId) is StandingsWindow standings)
            standings.SetRows(settings.StandingsMyClass, settings.StandingsOtherClasses);
    }

    // The saved value, or the nearest choice to it
    private static int Nearest(int[] values, int value) => values.OrderBy(v => Math.Abs(v - value)).First();

    private OverlayManager CreateOverlayManager()
    {
        // The overlays' colors, before any opens: the Overlay Color Scheme saved in collector.json
        OverlayTheme.Install();
        _fillingOverlayCards = true;
        (OverlayTheme.Current == OverlayColorScheme.MultiColor ? SchemeMultiColor : SchemeRacingCoach).IsChecked = true;
        _fillingOverlayCards = false;
        var manager = new OverlayManager(
        [
            new(TargetTelemetryId, "overlays.targetTelemetry", "overlays.targetTelemetryDesc", true, 0.85, () => true, () =>
            {
                // Without the overlay's boxes if TelemetryEngine.js doesn't load (logged); stopped once it's closed
                var window = new TargetTelemetryWindow(_engine, OpenOverlayFeed());
                window.Closed += (_, _) => Dispatcher.BeginInvoke(CloseOverlayFeed);
                return window;
            }),
            new(RotationId, "overlays.rotation", "overlays.rotationDesc", false, 0.7, () => RotationAllowed, () => new RotationWindow(_engine)),
            new(SteeringId, "overlays.steering", "overlays.steeringDesc", true, 0.85, () => true, () => new SteeringWindow(_engine)),
            new(RelativeId, "overlays.relative", "overlays.relativeDesc", true, 0.92, () => true, () =>
            {
                var settings = CollectorSettings.Load();
                return new RelativeWindow(_engine, settings.RelativeAhead, settings.RelativeBehind);
            }),
            new(StandingsId, "overlays.standings", "overlays.standingsDesc", true, 0.92, () => true, () =>
            {
                var settings = CollectorSettings.Load();
                return new StandingsWindow(_engine, settings.StandingsMyClass, settings.StandingsOtherClasses);
            }),
            new(RadarId, "overlays.radar", "overlays.radarDesc", true, 0.9, () => true,
                () => new RadarWindow(_engine)),
        ]);
        manager.Changed += RefreshOverlayCards;
        return manager;
    }

    // Overlay Color Scheme's radio buttons: every overlay in that scheme, open ones at once, remembered in collector.json
    private void OverlayScheme_Checked(object sender, RoutedEventArgs e)
    {
        if (_fillingOverlayCards)
            return;
        var scheme = sender == SchemeMultiColor ? OverlayColorScheme.MultiColor : OverlayColorScheme.RacingCoach;
        OverlayTheme.Set(scheme);
        ActivityLog.Shared.Write($"Overlay color scheme: {(scheme == OverlayColorScheme.MultiColor ? "Multi-color" : "RacingCoach Theme")}.");
    }

    // Opens every enabled overlay, or closes them all while any is open. With none enabled, shows Manage Overlays
    private void LaunchOverlays_Click(object sender, RoutedEventArgs e)
    {
        if (_overlays.AnyOpen)
        {
            _overlays.CloseAll();
            return;
        }
        if (_overlays.LaunchEnabled() == 0)
        {
            OverlaysTab.IsChecked = true;
            ActivityLog.Shared.Write("No overlays are enabled: turn some on in Manage Overlays.");
        }
    }

    private void BuildOverlayCards()
    {
        OverlayCards.Children.Clear();
        _overlayCards.Clear();
        foreach (var kind in _overlays.Kinds)
        {
            var card = MakeOverlayCard(kind);
            _overlayCards.Add(card);
            OverlayCards.Children.Add(card.Root);
        }
        RefreshOverlayCards();
    }

    private OverlayCard MakeOverlayCard(OverlayManager.Kind kind)
    {
        var id = kind.Id;
        TextBlock Text(string style) => new() { Style = (Style)FindResource(style), TextWrapping = TextWrapping.Wrap };
        TextBox Box() => new()
        {
            Width = 64, FontSize = 12, Padding = new Thickness(6, 3, 6, 3), Margin = new Thickness(6, 0, 0, 0), MaxLength = 6,
            Background = (System.Windows.Media.Brush)FindResource("SecondaryBrush"), Foreground = (System.Windows.Media.Brush)FindResource("FgBrush"),
            BorderBrush = (System.Windows.Media.Brush)FindResource("BorderBrush"), CaretBrush = (System.Windows.Media.Brush)FindResource("FgBrush"),
            VerticalAlignment = VerticalAlignment.Center,
        };
        Button MakeButton(string style) => new() { Style = (Style)FindResource(style), Margin = new Thickness(0, 0, 8, 0) };

        var name = Text("Value");
        name.FontSize = 16;
        var description = Text("Muted");
        description.Margin = new Thickness(0, 2, 0, 0);
        var enabledLabel = new TextBlock { FontSize = 12, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 8, 0) };
        var enabled = new ToggleButton { Style = (Style)FindResource("Switch"), VerticalAlignment = VerticalAlignment.Center };
        enabled.Checked += (_, _) => { if (!_fillingOverlayCards) _overlays.SetEnabled(id, true); };
        enabled.Unchecked += (_, _) => { if (!_fillingOverlayCards) _overlays.SetEnabled(id, false); };

        var open = MakeButton("PrimaryButton");
        open.Click += (_, _) =>
        {
            if (_overlays.IsOpen(id))
                _overlays.Close(id);
            else
                _overlays.Open(id);
        };
        var reset = MakeButton("Button");
        reset.Click += (_, _) => _overlays.ResetPosition(id);

        var positionLabel = new TextBlock { FontSize = 12, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 0, 0) };
        var x = Box();
        var y = Box();
        var positionNote = Text("Muted");
        positionNote.FontSize = 11;
        positionNote.Margin = new Thickness(8, 0, 0, 0);
        positionNote.VerticalAlignment = VerticalAlignment.Center;

        var opacityLabel = new TextBlock { FontSize = 12, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(16, 0, 0, 0) };
        var opacity = new Slider
        {
            Width = 120, Minimum = OverlayManager.MinOpacity * 100, Maximum = 100, SmallChange = 5, LargeChange = 10, TickFrequency = 5,
            IsSnapToTickEnabled = true, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 8, 0),
        };
        var opacityText = new TextBlock { FontSize = 12, Width = 40, VerticalAlignment = VerticalAlignment.Center, Style = (Style)FindResource("Muted") };
        opacity.ValueChanged += (_, e) =>
        {
            opacityText.Text = $"{e.NewValue:0}%";
            if (!_fillingOverlayCards)
                _overlays.SetOpacity(id, e.NewValue / 100);
        };

        var card = new OverlayCard
        {
            Kind = kind, Root = null!, Name = name, Description = description, EnabledLabel = enabledLabel, Enabled = enabled, OpenButton = open,
            ResetButton = reset, PositionLabel = positionLabel, X = x, Y = y, PositionNote = positionNote, OpacityLabel = opacityLabel,
            Opacity = opacity, OpacityText = opacityText,
        };
        void ApplyPosition()
        {
            var culture = CultureInfo.CurrentCulture;
            if (!double.TryParse(x.Text, NumberStyles.Float, culture, out var left) || !double.TryParse(y.Text, NumberStyles.Float, culture, out var top))
            {
                RefreshOverlayCards();
                return;
            }
            card.PositionNoteKey = _overlays.SetPosition(id, Math.Round(left), Math.Round(top)) ? null : "overlays.offScreen";
            RefreshOverlayCards();
        }
        foreach (var box in new[] { x, y })
            box.KeyDown += (_, e) =>
            {
                if (e.Key == Key.Enter)
                {
                    ApplyPosition();
                    e.Handled = true;
                }
            };

        // Header: name and description on the left, the Enabled switch on the right
        var header = new DockPanel();
        var switchPanel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(16, 2, 0, 0) };
        switchPanel.Children.Add(enabledLabel);
        switchPanel.Children.Add(enabled);
        DockPanel.SetDock(switchPanel, Dock.Right);
        header.Children.Add(switchPanel);
        var titles = new StackPanel();
        titles.Children.Add(name);
        titles.Children.Add(description);
        header.Children.Add(titles);

        // Controls: Open, Reset position, X and Y, opacity
        var controls = new WrapPanel { Margin = new Thickness(0, 12, 0, 0) };
        controls.Children.Add(open);
        controls.Children.Add(reset);
        controls.Children.Add(positionLabel);
        controls.Children.Add(new TextBlock { Text = "X", FontSize = 12, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 0, 0) });
        controls.Children.Add(x);
        controls.Children.Add(new TextBlock { Text = "Y", FontSize = 12, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(10, 0, 0, 0) });
        controls.Children.Add(y);
        controls.Children.Add(positionNote);
        controls.Children.Add(opacityLabel);
        controls.Children.Add(opacity);
        controls.Children.Add(opacityText);

        var body = new StackPanel();
        body.Children.Add(header);
        body.Children.Add(controls);

        // The overlay's own options (cars ahead and behind, cars per class, range)
        if (OptionsFor(id) is { Length: > 0 } options)
        {
            var rows = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 12, 0, 0) };
            foreach (var option in options)
            {
                var combo = new ComboBox { Style = (Style)FindResource("Combo"), Width = 60, Margin = new Thickness(8, 0, 16, 0) };
                foreach (var value in option.Values)
                    combo.Items.Add(value);
                combo.SelectionChanged += (_, _) =>
                {
                    if (_fillingOverlayCards || combo.SelectedItem is not int value)
                        return;
                    var settings = CollectorSettings.Load();
                    option.Set(settings, value);
                    settings.Save();
                    ApplyOverlayOptions(settings);
                };
                option.Combo = combo;
                card.Options.Add(option);
                rows.Children.Add(option.Label);
                rows.Children.Add(combo);
            }
            body.Children.Add(rows);
        }

        card.Root = new Border { Style = (Style)FindResource("Card"), Margin = new Thickness(0, 0, 0, 12), Child = body };
        return card;
    }

    // The cards as things are now: texts in the window's language, each overlay's switch, open state, position and
    // opacity; the Launch Overlays button says Close Overlays while any is open
    private void RefreshOverlayCards()
    {
        if (_overlays is null || LaunchOverlaysButton is null)
            return;
        LaunchOverlaysButton.Content = T(_overlays.AnyOpen ? "main.closeOverlays" : "main.launchOverlays");
        var settings = CollectorSettings.Load();
        _fillingOverlayCards = true;
        try
        {
            foreach (var card in _overlayCards)
            {
                var id = card.Kind.Id;
                var allowed = card.Kind.Allowed();
                card.Root.Visibility = allowed ? Visibility.Visible : Visibility.Collapsed;
                var placement = _overlays.Placement(id);
                card.Name.Text = T(card.Kind.NameKey);
                card.Description.Text = T(card.Kind.DescriptionKey) + (id == RotationId ? $" {T("overlays.coachOnly")}." : "");
                card.EnabledLabel.Text = T("overlays.enabled");
                card.Enabled.IsChecked = placement.Enabled;
                card.OpenButton.Content = T(_overlays.IsOpen(id) ? "overlays.close" : "overlays.open");
                card.ResetButton.Content = T("overlays.reset");
                card.ResetButton.IsEnabled = placement.Left is not null || _overlays.IsOpen(id);
                card.PositionLabel.Text = T("overlays.position");
                card.PositionLabel.ToolTip = T("overlays.positionTip");
                var culture = CultureInfo.CurrentCulture;
                if (!card.X.IsKeyboardFocusWithin)
                    card.X.Text = placement.Left?.ToString("0", culture) ?? "";
                if (!card.Y.IsKeyboardFocusWithin)
                    card.Y.Text = placement.Top?.ToString("0", culture) ?? "";
                card.PositionNote.Text = card.PositionNoteKey is { } note ? T(note) : placement.Left is null ? T("overlays.notPlaced") : "";
                card.OpacityLabel.Text = T("overlays.opacity");
                card.Opacity.Value = Math.Round(Math.Clamp(placement.Opacity ?? card.Kind.DefaultOpacity, OverlayManager.MinOpacity, 1) * 100);
                card.OpacityText.Text = $"{card.Opacity.Value:0}%";
                foreach (var option in card.Options)
                {
                    option.Label.Text = T(option.LabelKey);
                    if (option.Combo is not null)
                        option.Combo.SelectedItem = Nearest(option.Values, option.Get(settings));
                }
            }
        }
        finally
        {
            _fillingOverlayCards = false;
        }
    }
}
