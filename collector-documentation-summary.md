# RacingCoach.app Collector Documentation Summary

## Overview
The RacingCoach.app collector is a .NET-based application designed to work with iRacing telemetry data, providing real-time analysis, AI coaching, and live racing visualization features. It runs as a single-file executable (.exe) with no external dependencies required on the sim PC.

## Core Features and Functionality

### Live Racing Experience
- Real-time telemetry processing from iRacing
- Live map visualization with satellite tiles and track data
- Driver-specific car tracking with position, lap times, and race statistics
- Support for multiple sessions (races, qualifying, practice)
- Field information including drivers' names, numbers, cars, classes, colors, ratings

### Telemetry and Data Processing
- Real-time processing of iRacing telemetry data
- Car positioning, lap progress, race position tracking
- Lap time analysis including best laps, last laps, and current lap times
- Pit road detection, off-track status, gear information
- Weather data from iRacing (temperature, humidity, wind, precipitation)
- Session flags and state management

### AI Coaching Features
- In-Car AI Coach with voice coaching
- Race announcers that provide commentary on race events
- Driver radio functionality for voice communication
- Race engineer answers to driver questions
- Setup engineer for car setup recommendations
- Race strategist for pit strategy advice

### Visual Overlays
- Target Telemetry overlay showing brake, throttle, and gear traces
- Steering overlay with steering wheel angle comparison
- Relative position overlay showing gaps to cars ahead/behind
- Standings overlay showing class leaderboards
- Radar overlay showing nearby cars relative to driver's position

## Technical Specifications

### Version Requirements
- Collector versions 1.52.0+ include driver inputs recording (20 times/sec)
- Version 1.53.0+ includes session time and lap information
- Version 1.54.0+ includes session name, flags, weather data
- Version 1.55.0+ includes coach speaking detection
- Version 1.56.0+ includes driver radio functionality
- Version 1.58.0+ includes voice message handling and race engineer responses
- Version 1.67.0+ includes car setup information in live updates

### API Endpoints
- `/api/map-tiles` - Satellite tiles with upload key authentication
- `/api/live` - Live racing data endpoint
- `/api/live/announcer` - Race announcer commentary
- `/api/live/radio-speech` - Driver radio speech synthesis
- `/api/collector/radio` - Radio message upload
- `/api/collector/target-lap` - Target lap data retrieval
- `/api/collector/rotation` - Rotation model analysis
- `/api/collector/policy-acceptance` - Legal acceptance reporting

### File Structure and Paths
- Main collector project: `collector/RacingCoach.Collector/`
- Installer configuration: `collector/installer/`
- Rotation model implementation: `rotation-model/`
- Utility scripts: `scripts/`
- Core libraries: `src/lib/`
- Website components: `src/components/`

### Collector Updates and Release Process
- Releases tagged with `collector-v<version>` format (e.g., `collector-v1.2.0`)
- Single-file executable built with .NET 10 SDK
- Self-updating mechanism using GitHub releases
- Installer process using Inno Setup 6.7.3
- Code signing via Azure Artifact Signing (Clarivex LLC)
- Automatic update checking at startup

## Security and Monitoring

### Security Headers
- HSTS (2 years, subdomains)
- `nosniff` and `X-Frame-Options: DENY`
- Referrer-Policy: strict-origin-when-cross-origin
- Content-Security-Policies (enforced and report-only)
- Permissions-Policy for microphone access

### Error Monitoring
- Server error tracking with fingerprinting
- Email notifications for new error types
- 30-day retention of error records

### Spend Monitoring
- AI usage cost tracking (tokens)
- Satellite tile costs
- Daily alerts for spending thresholds
- Emergency stop feature when exceeding ceiling

## Installation and Setup

### Installer Process
- Inno Setup 6.7.3 with branding from `collector/installer/branding/`
- Install folder: `Program Files\RacingCoach.app Collector`
- Legal acceptance tracking via registry
- Silent installation support with `/ACCEPTTERMS=1` parameter

### System Requirements
- Windows PC running iRacing
- .NET runtime (included in single-file executable)
- USB HID devices for pedal and button input
- Internet connectivity for updates and AI services

## Development and Testing

### Build Process
- Local builds: `dotnet publish -c Release -r win-x64 --self-contained true`
- Single-file publishing with compression
- Installer generation via Inno Setup

### Testing
- Unit tests for core components
- Database test suites (PostgreSQL 17)
- Playwright browser tests
- Collector core tests (`npm run test:collector-core`)
- Rotation model regression tests (`npm run test:rotation`)

## Integration Points

### iRacing Integration
- Real-time telemetry processing from iRacing
- Session information and driver data
- Weather and track conditions
- Car positioning and lap time calculations

### External Services
- AI services for coaching, speech synthesis, and natural language processing
- Satellite tile providers for map visualization
- Stripe for payment processing (when applicable)
- Discord API for avatar display

## Data Handling and Privacy

### Data Collection
- Driver inputs recorded 20 times per second
- Session telemetry data from iRacing
- Legal acceptance records for terms of service and privacy policy
- AI usage tracking for cost monitoring

### Data Security
- Authentication via upload keys
- Secure storage of sensitive information
- Privacy-focused design with user consent mechanisms
- Compliance with data protection regulations

## Performance Characteristics

### Real-time Processing
- 60 FPS rendering for live telemetry visualization
- Efficient processing of iRacing telemetry streams
- Smooth animation and overlay updates
- Low latency communication between collector and website

### Resource Usage
- Optimized memory usage for real-time data processing
- Efficient file I/O for lap and session data
- Single-threaded operation with background tasks
- Minimal system resource requirements

## Future Considerations

### Development Roadmap
- Continued enhancement of AI coaching features
- Expansion of overlay capabilities
- Integration of new iRacing telemetry data
- Improved performance optimization

### Maintenance
- Regular updates for iRacing compatibility
- Security patches and monitoring improvements
- Documentation updates with new features
- Performance enhancements based on user feedback