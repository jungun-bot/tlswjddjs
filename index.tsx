import { GoogleGenAI, Type } from "@google/genai";

// Data structure for the results
interface MeasurementData {
    time: number;
    shearStress: string;
    horizontalDisplacement: string;
}

// Store results in memory
let results: MeasurementData[] = [];

// Main app logic
document.addEventListener('DOMContentLoaded', () => {
    const videoUpload = document.getElementById('video-upload') as HTMLInputElement;
    const processingSection = document.getElementById('processing-section') as HTMLElement;
    const videoPreview = document.getElementById('video-preview') as HTMLVideoElement;
    const timeSlider = document.getElementById('time-slider') as HTMLInputElement;
    const timeDisplay = document.getElementById('time-display') as HTMLSpanElement;
    const startLoggingBtn = document.getElementById('start-logging-btn') as HTMLButtonElement;
    const loadingSection = document.getElementById('loading-section') as HTMLElement;
    const loadingStatus = document.getElementById('loading-status') as HTMLParagraphElement;
    const resultsSection = document.getElementById('results-section') as HTMLElement;
    const resultsTableBody = document.querySelector('#results-table tbody') as HTMLElement;
    const downloadCsvBtn = document.getElementById('download-csv-btn') as HTMLButtonElement;

    startLoggingBtn.disabled = true;

    let ai: GoogleGenAI;
    try {
        ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
    } catch (error) {
        console.error("Failed to initialize GoogleGenAI:", error);
        loadingStatus.textContent = "Error: Could not initialize AI. Please check your API key setup.";
        loadingSection.classList.remove('hidden');
        (document.getElementById('upload-section') as HTMLElement).classList.add('hidden');
        return;
    }

    // --- Helper Functions ---
    function formatTime(seconds: number): string {
        const currentTime = isNaN(seconds) ? 0 : seconds;
        const min = Math.floor(currentTime / 60);
        const sec = Math.floor(currentTime % 60);
        const ms = Math.floor((currentTime - Math.floor(currentTime)) * 1000);
        return `${min.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
    }

    function updateStartTimeDisplay() {
        timeDisplay.textContent = formatTime(videoPreview.currentTime);
    }

    // --- Event Listeners ---
    videoUpload.addEventListener('change', () => {
        const file = videoUpload.files?.[0];
        if (file) {
            // Revoke previous object URL to avoid memory leaks
            if (videoPreview.src) {
                URL.revokeObjectURL(videoPreview.src);
            }
            const fileURL = URL.createObjectURL(file);
            videoPreview.src = fileURL;

            // Show processing section with a loading state
            processingSection.classList.remove('hidden');
            resultsSection.classList.add('hidden');
            loadingSection.classList.add('hidden');
            startLoggingBtn.disabled = true;
            startLoggingBtn.textContent = 'Loading Video...';

            results = []; // Clear previous results
            timeSlider.value = '0';
            updateStartTimeDisplay();
        }
    });
    
    videoPreview.addEventListener('error', () => {
        console.error('Video Error:', videoPreview.error);
        alert(`Failed to load video. The format might be unsupported. Please use a standard web format like MP4. Error: ${videoPreview.error?.message}`);
        processingSection.classList.add('hidden');
    });

    // This event fires when the browser has loaded the current frame of the audio/video
    videoPreview.addEventListener('loadeddata', () => {
        if (videoPreview.readyState >= 2) { // HAVE_CURRENT_DATA
            startLoggingBtn.disabled = false;
            startLoggingBtn.textContent = 'Start Logging from Selected Time';
        }
    });
    
    videoPreview.addEventListener('loadedmetadata', () => {
        timeSlider.max = videoPreview.duration.toString();
        updateStartTimeDisplay();
    });

    videoPreview.addEventListener('timeupdate', () => {
        timeSlider.value = videoPreview.currentTime.toString();
        updateStartTimeDisplay();
    });

    timeSlider.addEventListener('input', () => {
        videoPreview.currentTime = parseFloat(timeSlider.value);
    });

    startLoggingBtn.addEventListener('click', async () => {
        results = []; // Clear previous results immediately
        resultsTableBody.innerHTML = ''; // Clear table view immediately

        const startTime = videoPreview.currentTime;
        processingSection.classList.add('hidden');
        resultsSection.classList.add('hidden'); // Hide old results
        loadingSection.classList.remove('hidden');
        loadingStatus.textContent = "Starting analysis...";

        try {
            await extractDataFromVideo(startTime);
            renderResults();
            loadingSection.classList.add('hidden');
            resultsSection.classList.remove('hidden');
            alert('Video analysis complete!');
        } catch (error) {
            console.error("An error occurred during video processing:", error);
            loadingStatus.textContent = `An error occurred: ${error.message}. Please try again.`;
            processingSection.classList.remove('hidden'); // Show processing section again if fails
        }
    });

    downloadCsvBtn.addEventListener('click', () => {
        downloadCSV();
    });
    
    async function extractDataFromVideo(startTime: number) {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) {
            throw new Error('Could not get canvas context');
        }
    
        const duration = videoPreview.duration;
        const interval = 10; // seconds
        const timestamps: number[] = [];
    
        // 1. Calculate all timestamps to be processed
        for (let t = startTime; t < duration; t += interval) {
            timestamps.push(t);
        }
    
        if (timestamps.length === 0) {
            console.warn("No timestamps to process.");
            return;
        }
    
        // 2. Extract all frames sequentially to avoid video seeking race conditions
        loadingStatus.textContent = `Step 1/3: Extracting ${timestamps.length} frames from the video...`;
        const frameDataArray: { time: number; data: string }[] = [];
        for (const time of timestamps) {
            const frameData = await getFrameAsBase64(time, canvas, context);
            frameDataArray.push({ time: time, data: frameData });
        }
    
        // 3. Prepare and run API calls in parallel
        loadingStatus.textContent = `Step 2/3: Analyzing ${timestamps.length} frames with AI. This may take a moment...`;
    
        const model = 'gemini-2.5-flash'; // Use the faster model for better performance
    
        const apiPromises = frameDataArray.map(frame => {
            const prompt = `
            Analyze this image of an instrument panel. The panel has multiple sections arranged vertically.
            I need the numerical values from the 3rd and 4th sections from the top.
            - The 3rd section represents "Shear Stress".
            - The 4th section represents "Horizontal Displacement".
            Extract only the numbers.
            `;
    
            return ai.models.generateContent({
                model: model,
                contents: {
                    parts: [
                        { text: prompt },
                        {
                            inlineData: {
                                mimeType: 'image/jpeg',
                                data: frame.data,
                            },
                        },
                    ],
                },
                config: {
                    responseMimeType: 'application/json',
                    responseSchema: {
                        type: Type.OBJECT,
                        properties: {
                            shearStress: { type: Type.STRING, description: 'The numerical value for shear stress.' },
                            horizontalDisplacement: { type: Type.STRING, description: 'The numerical value for horizontal displacement.' },
                        },
                        required: ['shearStress', 'horizontalDisplacement'],
                    },
                },
            }).then(response => ({
                time: Math.round(frame.time - startTime),
                response: response,
            }));
        });
    
        const settledPromises = await Promise.allSettled(apiPromises);
    
        // 4. Process results
        loadingStatus.textContent = `Step 3/3: Compiling results...`;
        
        // Use index to correlate with original frame data array in case of failure
        settledPromises.forEach((result, index) => {
            const time = Math.round(frameDataArray[index].time - startTime);
            if (result.status === 'fulfilled') {
                const { response } = result.value;
                try {
                    const jsonString = response.text.trim();
                    const data = JSON.parse(jsonString);
                    results.push({
                        time: time,
                        shearStress: data.shearStress || 'N/A',
                        horizontalDisplacement: data.horizontalDisplacement || 'N/A',
                    });
                } catch (e) {
                    console.error(`Failed to parse AI response for time ${time}s:`, e, response.text);
                    results.push({
                        time: time,
                        shearStress: 'Parse Error',
                        horizontalDisplacement: 'Parse Error',
                    });
                }
            } else {
                console.error(`API call failed for time ${time}s:`, result.reason);
                results.push({
                    time: time,
                    shearStress: 'API Error',
                    horizontalDisplacement: 'API Error',
                });
            }
        });
    
        // 5. Sort results by time, as they may come back out of order
        results.sort((a, b) => a.time - b.time);
    }

    function getFrameAsBase64(time: number, canvas: HTMLCanvasElement, context: CanvasRenderingContext2D): Promise<string> {
        return new Promise((resolve, reject) => {
            const onSeeked = () => {
                videoPreview.removeEventListener('seeked', onSeeked);
                videoPreview.removeEventListener('error', onError);
                
                // Use requestAnimationFrame to wait for the browser to paint the new frame.
                // This is more reliable than a fixed timeout.
                requestAnimationFrame(() => {
                    canvas.width = videoPreview.videoWidth;
                    canvas.height = videoPreview.videoHeight;
                    context.drawImage(videoPreview, 0, 0, canvas.width, canvas.height);
                    const base64Data = canvas.toDataURL('image/jpeg').split(',')[1];
                    resolve(base64Data);
                });
            };

            const onError = (e) => {
                 videoPreview.removeEventListener('seeked', onSeeked);
                 videoPreview.removeEventListener('error', onError);
                 console.error("Video seeking error:", videoPreview.error);
                 reject(new Error(`Failed to seek video. Error code: ${videoPreview.error?.code}`));
            }

            videoPreview.addEventListener('seeked', onSeeked);
            videoPreview.addEventListener('error', onError);
            videoPreview.currentTime = time;
        });
    }

    function renderResults() {
        resultsTableBody.innerHTML = ''; // Clear existing rows
        if (results.length === 0) {
            resultsTableBody.innerHTML = '<tr><td colspan="3">No data was extracted. Please check the video or start time.</td></tr>';
            return;
        }

        for (const data of results) {
            const row = document.createElement('tr');
            row.innerHTML = `
                <td>${data.time}</td>
                <td>${data.shearStress}</td>
                <td>${data.horizontalDisplacement}</td>
            `;
            resultsTableBody.appendChild(row);
        }
    }

    function downloadCSV() {
        if (results.length === 0) {
            alert('No data to download.');
            return;
        }
        
        const headers = ['Time (s)', 'Shear Stress', 'Horizontal Displacement'];
        const csvRows = [headers.join(',')];

        for (const row of results) {
            const values = [row.time, `"${row.shearStress}"`, `"${row.horizontalDisplacement}"`];
            csvRows.push(values.join(','));
        }

        const csvString = csvRows.join('\n');
        const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });

        const link = document.createElement('a');
        if (link.download !== undefined) {
            const url = URL.createObjectURL(blob);
            link.setAttribute('href', url);
            link.setAttribute('download', 'machinery_log.csv');
            link.style.visibility = 'hidden';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        }
    }
});